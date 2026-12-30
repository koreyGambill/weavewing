import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  type Channel,
  ChannelDispatchInput,
  ChannelList,
  type ChannelError,
  type ChannelPost,
  GroupId,
  MonitoringFindingId,
  NotificationId,
  ProjectId,
  ScheduledTaskId,
  ThreadId,
  type ChannelSubscription,
  type NotificationSource,
  type NotificationStreamEvent,
} from "@weave/contracts";
import { savedNotifySettings, withNotifyChoice } from "@weave/shared/channelNotify";
import { channelReadState, isPostRead } from "@weave/shared/feedPostState";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as Service from "./NotificationService.ts";

const testLayer = Service.layer.pipe(
  Layer.provideMerge(Layer.merge(Sqlite.layerMemory, NodeCrypto.layer)),
);
const isChannelDispatch = Schema.is(ChannelDispatchInput);
const encodeList = Schema.encodeEffect(Schema.fromJsonString(ChannelList));
const decodeList = Schema.decodeUnknownEffect(Schema.fromJsonString(ChannelList));
const agent = (thread: string): NotificationSource => ({
  kind: "agent",
  threadId: ThreadId.make(thread),
});
const raiseInput = (source: NotificationSource, title: string) => ({
  severity: "warning" as const,
  title,
  source,
  threadId: source.kind === "agent" ? source.threadId : null,
  projectId: null,
});

const subscribe = Effect.gen(function* () {
  const service = yield* Service.NotificationService;
  const events = yield* Queue.unbounded<NotificationStreamEvent>();
  yield* Stream.runForEach(service.subscribe(), (event) => Queue.offer(events, event)).pipe(
    Effect.forkScoped({ startImmediately: true }),
  );
  return events;
});

it.effect(
  "walks every reverse state, dedupes repeats and keeps pending ones out of the inbox",
  () =>
    Effect.gen(function* () {
      const service = yield* Service.NotificationService;
      const events = yield* subscribe;
      assert.deepStrictEqual(yield* Queue.take(events), {
        type: "snapshot",
        unreadCount: 0,
        maxUnreadSeverity: null,
        items: [],
      });

      const first = yield* service.raise({
        ...raiseInput(agent("t1"), "Lands ran from bash"),
        body: "one",
      });
      assert.strictEqual(first.status, "delivered");
      const id = first.notification.id;
      assert.deepInclude(yield* Queue.take(events), {
        type: "upsert",
        unreadCount: 1,
        maxUnreadSeverity: "warning",
      });

      const update = (action: Parameters<typeof service.update>[0]["action"]) =>
        service.update({ ids: [id], action }).pipe(Effect.map(({ items }) => items[0]!));
      assert.isNotNull((yield* update({ type: "read" })).readAt);
      assert.strictEqual((yield* Queue.take(events)).unreadCount, 0);
      assert.isNull((yield* update({ type: "unread" })).readAt);
      assert.strictEqual((yield* Queue.take(events)).unreadCount, 1);
      assert.isNotNull((yield* update({ type: "dismiss" })).dismissedAt);
      assert.strictEqual((yield* Queue.take(events)).unreadCount, 0);

      // A repeat resurfaces a dismissed one, asks to be read and, unread, keeps its highest severity.
      yield* update({ type: "read" });
      yield* Queue.take(events);
      const repeat = yield* service.raise({
        ...raiseInput(agent("t1"), "Lands ran from bash"),
        severity: "warning",
        body: "two",
      });
      assert.strictEqual(repeat.status, "repeat");
      assert.strictEqual(repeat.notification.id, id);
      assert.strictEqual(repeat.notification.repeatCount, 1);
      assert.strictEqual(repeat.notification.body, "two");
      assert.strictEqual(repeat.notification.severity, "warning");
      assert.isNull(repeat.notification.readAt);
      assert.isNull(repeat.notification.dismissedAt);
      assert.deepInclude(yield* Queue.take(events), {
        unreadCount: 1,
        maxUnreadSeverity: "warning",
      });
      const louder = yield* service.raise({
        ...raiseInput(agent("t1"), "Lands ran from bash"),
        severity: "critical",
      });
      assert.strictEqual(louder.notification.severity, "critical");
      yield* Queue.take(events);
      const quieter = yield* service.raise({
        ...raiseInput(agent("t1"), "Lands ran from bash"),
        severity: "warning",
      });
      assert.strictEqual(quieter.notification.severity, "critical");
      yield* Queue.take(events);
      assert.isNotNull((yield* update({ type: "dismiss" })).dismissedAt);
      yield* Queue.take(events);
      assert.isNull((yield* update({ type: "restore" })).dismissedAt);
      assert.strictEqual((yield* Queue.take(events)).unreadCount, 1);

      // A snooze ending publishes the woken item and fresh counts without any other change.
      const until = DateTime.formatIso(DateTime.add(yield* DateTime.now, { hours: 1 }));
      assert.strictEqual((yield* update({ type: "snooze", until })).snoozedUntil, until);
      assert.strictEqual((yield* Queue.take(events)).unreadCount, 0);
      assert.deepStrictEqual(yield* service.markAllRead(), { count: 0 });
      yield* TestClock.adjust("1 hour");
      const woke = yield* Queue.take(events);
      assert.deepInclude(woke, { type: "upsert", unreadCount: 1 });
      assert.deepStrictEqual(
        woke.items.map((item) => item.id),
        [id],
      );
      // A repeat keeps the snooze.
      yield* update({
        type: "snooze",
        until: DateTime.formatIso(DateTime.add(yield* DateTime.now, { hours: 1 })),
      });
      yield* Queue.take(events);
      const snoozedRepeat = yield* service.raise(raiseInput(agent("t1"), "Lands ran from bash"));
      assert.isNotNull(snoozedRepeat.notification.snoozedUntil);
      assert.strictEqual((yield* Queue.take(events)).unreadCount, 0);
      assert.isNull((yield* update({ type: "unsnooze" })).snoozedUntil);
      assert.strictEqual((yield* Queue.take(events)).unreadCount, 1);
      assert.deepStrictEqual(yield* service.markAllRead(), { count: 1 });
      assert.strictEqual((yield* Queue.take(events)).unreadCount, 0);

      // The same title for another target thread is its own notification.
      const elsewhere = yield* service.raise({
        ...raiseInput(agent("t1"), "Lands ran from bash"),
        threadId: ThreadId.make("t1-child"),
      });
      assert.notStrictEqual(elsewhere.notification.id, id);
      yield* Queue.take(events);
      yield* service.update({ ids: [elsewhere.notification.id], action: { type: "dismiss" } });
      yield* Queue.take(events);

      // Another thread's identical title is its own notification.
      const other = yield* service.raise({
        ...raiseInput(agent("t2"), "Lands ran from bash"),
        severity: "critical",
      });
      assert.notStrictEqual(other.notification.id, id);
      assert.deepInclude(yield* Queue.take(events), {
        unreadCount: 1,
        maxUnreadSeverity: "critical",
      });

      const pending = yield* service.raise({
        ...raiseInput(
          { kind: "automation", scheduledTaskId: ScheduledTaskId.make("task"), runId: "run" },
          "Exposure",
        ),
        verification: { status: "pending" },
      });
      assert.strictEqual(pending.status, "pending_verification");
      yield* service.update({ ids: [pending.notification.id], action: { type: "read" } });
      // A hidden row takes no repeats, so the next raise is verified on its own.
      const again = yield* service.raise({
        ...raiseInput(
          { kind: "automation", scheduledTaskId: ScheduledTaskId.make("task"), runId: "run-2" },
          "Exposure",
        ),
        verification: { status: "pending" },
      });
      assert.strictEqual(again.status, "pending_verification");
      assert.notStrictEqual(again.notification.id, pending.notification.id);
      const snapshot = yield* Queue.take(yield* subscribe);
      assert.deepStrictEqual(
        snapshot.items.map((item) => item.id),
        [other.notification.id, elsewhere.notification.id, id],
      );
      assert.strictEqual(snapshot.unreadCount, 1);
      assert.strictEqual(yield* Queue.size(events), 0);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.effect(
  "limits Alerts to its hourly post limit across every sender and dedupes within a day",
  () =>
    Effect.gen(function* () {
      const service = yield* Service.NotificationService;
      const task: NotificationSource = {
        kind: "automation",
        scheduledTaskId: ScheduledTaskId.make("task"),
        runId: "run-1",
      };
      const perSender = Service.ALERTS_POSTS_PER_HOUR / 2;
      for (let index = 0; index < perSender; index++) {
        yield* service.raise(raiseInput(agent("noisy"), `finding ${index}`));
        yield* service.raise(raiseInput({ ...task, runId: `run-${index}` }, "same finding"));
      }
      const refused = yield* Effect.flip(service.raise(raiseInput(agent("quiet"), "one more")));
      assert.strictEqual(refused._tag, "NotificationRateLimitedError");
      assert.strictEqual(
        refused.message,
        "Alerts takes at most 20 posts an hour. Try again after 1970-01-01T01:00:00.000Z.",
      );
      assert.strictEqual(
        (yield* Effect.flip(service.raise(raiseInput({ ...task, runId: "other" }, "x"))))._tag,
        "NotificationRateLimitedError",
      );

      yield* TestClock.adjust("1 hour");
      assert.strictEqual(
        (yield* service.raise(raiseInput(agent("noisy"), "one more"))).status,
        "delivered",
      );
      // Every run of a task dedupes into one notification for a day, then starts a new one.
      const repeat = yield* service.raise(raiseInput({ ...task, runId: "later" }, "same finding"));
      assert.strictEqual(repeat.status, "repeat");
      assert.strictEqual(repeat.notification.repeatCount, perSender);
      assert.deepInclude(repeat.notification.source, { runId: "later" });
      yield* TestClock.adjust("23 hours");
      assert.strictEqual(
        (yield* service.raise(raiseInput({ ...task, runId: "next-day" }, "same finding"))).status,
        "delivered",
      );
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.effect("reassessing a historical review keeps it dismissed and read", () =>
  Effect.gen(function* () {
    const service = yield* Service.NotificationService;
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO notifications (id, created_at, updated_at, severity, title, body, source_json,
      read_at, dismissed_at, dedupe_key) VALUES ('historical', '', '', 'warning', 'Review', 'old',
      '{"kind":"review","scheduledTaskId":"monitoring:watcher","runId":"r","findingId":"f"}',
      '1970-01-01T00:00:00.000Z', '1970-01-01T00:00:00.000Z', 'review:monitoring:watcher:f
f')`;
    yield* service.reviseFinding({
      scheduledTaskId: ScheduledTaskId.make("monitoring:watcher"),
      findingId: "f",
      body: "new report",
    });
    const [row] =
      yield* sql`SELECT body, read_at, dismissed_at FROM notifications WHERE id = 'historical'`;
    assert.deepStrictEqual(row, {
      body: "new report",
      read_at: "1970-01-01T00:00:00.000Z",
      dismissed_at: "1970-01-01T00:00:00.000Z",
    });
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.effect("skips a row that no longer decodes and refuses an invalid raise before writing", () =>
  Effect.gen(function* () {
    const service = yield* Service.NotificationService;
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO notifications (id, created_at, updated_at, severity, title, source_json, dedupe_key, repeat_count)
      VALUES ('notification:legacy', '1970-01-01T00:00:00.000Z', '1970-01-01T00:00:00.000Z', 'info', 'Old', '{"kind":"legacy"}', 'legacy', 0)`;
    const good = yield* service.raise(raiseInput(agent("t1"), "Lands ran from bash"));
    const [alerts] = yield* service.listChannels();
    if (!alerts) return yield* Effect.die("Expected the Alerts channel");
    const goodPage = yield* service.pageChannel({ channelId: alerts.id });
    assert.deepStrictEqual(
      goodPage.posts.map((post) => post.title),
      ["Lands ran from bash"],
    );
    yield* sql`INSERT INTO notifications (id, created_at, updated_at, severity, title, source_json, read_at, dedupe_key)
      VALUES ('newer-legacy', '1970-01-01T00:00:00.000Z', '1970-01-01T00:00:00.000Z', 'info', 'Old', '{"kind":"legacy"}', '1970-01-01T00:00:00.000Z', 'newer-legacy')`;
    const skipped = yield* service.pageChannel({ channelId: alerts.id, limit: 1 });
    assert.deepStrictEqual(skipped, { posts: [], nextCursor: 3 });
    assert.lengthOf((yield* service.pageChannel({ channelId: alerts.id, before: 3 })).posts, 1);
    const events = yield* subscribe;
    const snapshot = yield* Queue.take(events);
    assert.deepStrictEqual(
      snapshot.items.map((item) => item.id),
      [good.notification.id],
    );
    const read = yield* service.update({
      ids: [NotificationId.make("notification:legacy"), good.notification.id],
      action: { type: "read" },
    });
    assert.deepStrictEqual(
      read.items.map((item) => item.id),
      [good.notification.id],
    );
    yield* Queue.take(events);
    yield* service.update({ ids: [good.notification.id], action: { type: "unread" } });
    yield* Queue.take(events);
    assert.deepStrictEqual(yield* service.markAllRead(), { count: 1 });
    assert.strictEqual((yield* Queue.take(events)).unreadCount, 0);

    const refused = yield* Effect.flip(service.raise(raiseInput(agent("t1"), "x".repeat(121))));
    assert.strictEqual(refused._tag, "NotificationInvalidError");
    const rows = yield* sql<{ count: number }>`SELECT count(*) AS count FROM notifications`;
    assert.strictEqual(rows[0]?.count, 3);
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.effect("keeps waking snoozes after a bad row and after a failed pass", () => {
  const wakeFailed = Deferred.makeUnsafe<void>();
  const logger = Logger.make(({ message }) => {
    if (Array.isArray(message) && message[0] === "Notification snooze wake failed; retrying")
      Deferred.doneUnsafe(wakeFailed, Effect.void);
  });
  return Effect.gen(function* () {
    const service = yield* Service.NotificationService;
    const sql = yield* SqlClient.SqlClient;
    const inHours = (hours: number) =>
      DateTime.now.pipe(Effect.map((now) => DateTime.formatIso(DateTime.add(now, { hours }))));
    const events = yield* subscribe;
    yield* Queue.take(events);
    const first = yield* service.raise(raiseInput(agent("t1"), "first"));
    const second = yield* service.raise(raiseInput(agent("t1"), "second"));
    yield* Queue.take(events);
    yield* Queue.take(events);
    yield* sql`INSERT INTO notifications (id, created_at, updated_at, severity, title, source_json, snoozed_until, dedupe_key, repeat_count)
      VALUES ('notification:legacy', '1970-01-01T00:00:00.000Z', '1970-01-01T00:00:00.000Z', 'info', 'Old', '{"kind":"legacy"}', ${yield* inHours(1)}, 'legacy', 0)`;
    yield* service.update({
      ids: [first.notification.id],
      action: { type: "snooze", until: yield* inHours(2) },
    });
    yield* Queue.take(events);

    // The bad row wakes first: counts still publish and the same loop wakes the next one.
    yield* TestClock.adjust("1 hour");
    assert.deepInclude(yield* Queue.take(events), { type: "upsert", items: [] });
    yield* TestClock.adjust("1 hour");
    const woke = yield* Queue.take(events);
    assert.deepStrictEqual(
      woke.items.map((item) => item.id),
      [first.notification.id],
    );

    // A failed pass keeps its place and retries, so the wake it missed still publishes.
    yield* service.update({
      ids: [second.notification.id],
      action: { type: "snooze", until: yield* inHours(1) },
    });
    yield* Queue.take(events);
    yield* sql`ALTER TABLE notifications RENAME TO notifications_away`;
    yield* TestClock.adjust("1 hour");
    yield* Deferred.await(wakeFailed);
    yield* sql`ALTER TABLE notifications_away RENAME TO notifications`;
    yield* TestClock.adjust("1 minute");
    const retried = yield* Queue.take(events);
    assert.deepStrictEqual(
      retried.items.map((item) => item.id),
      [second.notification.id],
    );
  }).pipe(
    Effect.scoped,
    Effect.provide(testLayer.pipe(Layer.provideMerge(Logger.layer([logger])))),
  );
});

it.effect("refuses routine and review notifications before writing", () =>
  Effect.gen(function* () {
    const service = yield* Service.NotificationService;
    const sql = yield* SqlClient.SqlClient;
    for (const input of [
      { ...raiseInput(agent("routine"), "Finished"), severity: "info" as const },
      { ...raiseInput(agent("routine"), "Landed 1 change"), dedupeKey: "evidence:batch" },
      raiseInput(
        {
          kind: "review",
          scheduledTaskId: ScheduledTaskId.make("review"),
          runId: "r",
          findingId: MonitoringFindingId.make("f"),
        },
        "Style nit",
      ),
    ]) {
      assert.strictEqual(
        (yield* Effect.flip(service.raise(input)))._tag,
        "NotificationInvalidError",
      );
    }
    assert.deepStrictEqual(yield* sql`SELECT id FROM notifications`, []);
    for (const severity of ["warning", "critical"] as const) {
      const result = yield* service.raise({ ...raiseInput(agent(severity), severity), severity });
      assert.strictEqual(result.status, "delivered");
    }
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.effect(
  "alerts only after two consecutive failed task runs, including across service restarts",
  () =>
    Effect.gen(function* () {
      const service = yield* Service.NotificationService;
      const sql = yield* SqlClient.SqlClient;
      const taskId = ScheduledTaskId.make("task");
      yield* sql`INSERT INTO scheduled_tasks (task_id, title, prompt, enabled, schedule_json,
      project_id, workspace_strategy_json, model_selection_json, runtime_mode, interaction_mode,
      created_by, creation_source, created_at, updated_at, last_run_status, run_count)
      VALUES ('task', 'Audit', 'p', 1, '{}', 'project', '{}', '{}', 'full-access', 'default', 'user', 'web', '', '', 'never', 0)`;
      const finish = (
        id: string,
        status: string,
      ) => sql`INSERT INTO scheduled_task_runs (id, task_id, started_at, ended_at, status, trigger_json)
      VALUES (${id}, 'task', ${id}, ${id}, ${status}, '{}')`;
      yield* finish("1", "failed");
      yield* service.taskRunFinished(taskId);
      assert.deepStrictEqual(yield* sql`SELECT id FROM notifications`, []);
      yield* finish("2", "quiet");
      yield* finish("3", "failed");
      yield* service.taskRunFinished(taskId);
      assert.deepStrictEqual(yield* sql`SELECT id FROM notifications`, []);
      yield* finish("4", "failed");
      // A fresh service reads durable run history rather than a process-local failure counter.
      const fresh = yield* Layer.build(Layer.fresh(Service.layer));
      const restarted = Context.get(fresh, Service.NotificationService);
      yield* restarted.taskRunFinished(taskId);
      assert.deepStrictEqual(yield* sql`SELECT severity, title FROM notifications`, [
        { severity: "warning", title: "Repeated task failure: Audit" },
      ]);
      const [alert] = yield* sql<{ id: string }>`SELECT id FROM notifications`;
      const ids = [NotificationId.make(alert!.id)];
      yield* restarted.update({ ids, action: { type: "read" } });
      yield* restarted.update({ ids, action: { type: "dismiss" } });
      const dismissed =
        yield* sql`SELECT id, read_at, dismissed_at, repeat_count FROM notifications`;
      yield* restarted.taskRunFinished(taskId);
      yield* finish("5", "skipped");
      yield* finish("6", "failed");
      yield* restarted.taskRunFinished(taskId);
      const again = yield* Layer.build(Layer.fresh(Service.layer));
      yield* Context.get(again, Service.NotificationService).taskRunFinished(taskId);
      assert.deepStrictEqual(
        yield* sql`SELECT id, read_at, dismissed_at, repeat_count FROM notifications`,
        dismissed,
      );
      yield* finish("7", "quiet");
      yield* finish("8", "failed");
      yield* restarted.taskRunFinished(taskId);
      assert.strictEqual((yield* sql`SELECT id FROM notifications`).length, 1);
      yield* finish("9", "failed");
      yield* restarted.taskRunFinished(taskId);
      assert.strictEqual((yield* sql`SELECT id FROM notifications`).length, 2);
      assert.strictEqual(
        (yield* sql`SELECT id FROM notifications WHERE dismissed_at IS NULL`).length,
        1,
      );
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.effect("retains the newest 500 feed posts and advances unread independently of mute", () =>
  Effect.gen(function* () {
    const service = yield* Service.NotificationService;
    const author = { kind: "user", id: "test" } as const;
    const input = { name: "reports", title: "Finished report" };
    for (let index = 0; index < 501; index++) {
      if (index > 0 && index % 60 === 0) yield* TestClock.adjust("1 hour");
      yield* service.postChannel(input, { kind: "system", id: "script" });
    }
    const channels = yield* service.listChannels();
    const feed = channels.find((channel) => channel.slug === input.name);
    assert.isDefined(feed);
    if (feed === undefined) return;
    assert.strictEqual(feed.unreadCount, 500);
    assert.strictEqual(feed.postsRevision, 502);
    const first = yield* service.pageChannel({ channelId: feed.id, limit: 2 });
    assert.deepStrictEqual(
      first.posts.map((post) => post.id),
      [501, 500],
    );
    const second = yield* service.pageChannel({ channelId: feed.id, before: 500, limit: 2 });
    assert.deepStrictEqual(
      second.posts.map((post) => post.id),
      [499, 498],
    );
    assert.deepStrictEqual(
      (yield* service.pageChannel({ channelId: feed.id, before: 3 })).posts.map((post) => post.id),
      [2],
    );
    yield* service.dispatchChannel(
      {
        type: "channel.set-settings",
        channelId: feed.id,
        settings: { ...feed.settings, unreadDot: "muted", mustAcknowledge: true },
      },
      author,
    );
    yield* service.dispatchChannel(
      { type: "channel.mark-read", channelId: feed.id, postId: 499 },
      author,
    );
    yield* service.dispatchChannel(
      { type: "channel.mark-read", channelId: feed.id, postId: 498 },
      author,
    );
    const updated = (yield* service.listChannels()).find((channel) => channel.id === feed.id);
    assert.strictEqual(updated?.settings.unreadDot, "muted");
    assert.strictEqual(updated?.unreadCount, 2);
    assert.strictEqual(updated?.readThroughPostId, 499);
    assert.strictEqual(updated?.postsRevision, 503);
    for (const type of ["flag", "acknowledge"] as const) {
      yield* service.dispatchChannel(
        { type: "channel.post-action", channelId: feed.id, postId: 501, action: { type } },
        author,
      );
    }
    assert.strictEqual(
      (yield* service.listChannels()).find((channel) => channel.id === feed.id)?.postsRevision,
      505,
    );
    const flagged = yield* service.pageChannel({ channelId: feed.id, flagged: true });
    assert.strictEqual(flagged.posts[0]?.id, 501);
    assert.deepStrictEqual(flagged.posts[0]?.acknowledgedBy, author);
    assert.isNotNull(flagged.posts[0]?.acknowledgedAt);
    assert.lengthOf(
      (yield* service.pageChannel({ channelId: feed.id, flagged: true, unacknowledged: true }))
        .posts,
      0,
    );
    yield* service.dispatchChannel(
      { type: "channel.post-action", channelId: feed.id, postId: 501, action: { type: "delete" } },
      author,
    );
    assert.lengthOf((yield* service.pageChannel({ channelId: feed.id, postId: 501 })).posts, 0);
    assert.strictEqual(
      (yield* service.listChannels()).find((channel) => channel.id === feed.id)?.postsRevision,
      506,
    );
    assert.strictEqual(
      (yield* service.listChannels()).find((channel) => channel.id === feed.id)?.unreadCount,
      1,
    );
    yield* service.dispatchChannel(
      { type: "channel.rename", channelId: feed.id, name: "Build Reports" },
      author,
    );
    const renamed = yield* service.postChannel({ ...input, name: "Build Reports" }, author);
    assert.strictEqual(renamed.channelId, feed.id);
    assert.strictEqual(renamed.id, 502);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("validates links and UTF-8 byte bounds and preserves alert acknowledgement", () =>
  Effect.gen(function* () {
    const service = yield* Service.NotificationService;
    const report = { name: "reports", title: "Finished report" };
    const author = { kind: "user", id: "test" } as const;
    for (const invalid of [{ body: "é".repeat(8193) }, { link: "file:///report" }]) {
      const error = yield* service.postChannel({ ...report, ...invalid }, author).pipe(Effect.flip);
      assert.strictEqual(error.reason, "invalid-input");
    }
    const [alerts] = yield* service.listChannels();
    assert.isDefined(alerts);
    if (alerts === undefined) return;
    assert.strictEqual(alerts.settings.notify, "every-post");
    const protectedError = yield* service
      .dispatchChannel({ type: "channel.delete", channelId: alerts.id }, author)
      .pipe(Effect.flip);
    assert.strictEqual(protectedError.reason, "built-in");
    const original = yield* service.raise(raiseInput(agent("thread"), "Check production"));
    yield* service.raise({
      ...raiseInput(agent("thread"), "Pending review"),
      verification: { status: "pending" },
    });
    const { posts } = yield* service.pageChannel({ channelId: alerts.id });
    const [alert] = posts;
    assert.strictEqual(alert?.alert?.threadId, "thread");
    if (alert === undefined) return;
    assert.deepStrictEqual(
      yield* service.pageChannel({
        channelId: alerts.id,
        notificationId: original.notification.id,
      }),
      { posts: [alert], nextCursor: null },
    );
    const pending = yield* service.raise({
      ...raiseInput(agent("thread"), "Another pending review"),
      verification: { status: "pending" },
    });
    assert.deepStrictEqual(
      yield* service.pageChannel({ channelId: alerts.id, notificationId: pending.notification.id }),
      { posts: [], nextCursor: null },
    );
    yield* service.dispatchChannel(
      {
        type: "channel.post-action",
        channelId: alerts.id,
        postId: alert.id,
        action: { type: "acknowledge" },
      },
      author,
    );
    assert.strictEqual((yield* service.listChannels())[0]?.unacknowledgedCount, 0);
    yield* service.raise(raiseInput(agent("thread"), "Check production"));
    const repeated = yield* service.pageChannel({ channelId: alerts.id });
    assert.strictEqual(repeated.posts.length, 1);
    assert.strictEqual(repeated.posts[0]?.id, alert.id);
    assert.strictEqual(repeated.posts[0]?.alert?.repeatCount, 1);
    assert.strictEqual((yield* service.listChannels())[0]?.unacknowledgedCount, 1);
  }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "publishes an empty channel with its initial settings and rejects duplicate or reserved names",
  () =>
    Effect.gen(function* () {
      const service = yield* Service.NotificationService;
      const author = { kind: "user", id: "test" } as const;
      const events = yield* Queue.unbounded<ChannelList>();
      yield* Stream.runForEach(service.subscribeChannels(), (channels) =>
        Queue.offer(events, channels),
      ).pipe(Effect.forkScoped);
      assert.lengthOf(yield* Queue.take(events), 1);
      const settings = {
        unreadDot: "list-only",
        notify: "never",
        historyDays: 30,
        raiseBell: false,
        mustAcknowledge: true,
      } as const;
      yield* service.dispatchChannel(
        { type: "channel.create", name: "Build Reports", settings },
        author,
      );
      const created = (yield* Queue.take(events)).find(
        (channel) => channel.slug === "build-reports",
      );
      if (!created) return yield* Effect.die("Expected the new channel in the next snapshot");
      assert.deepStrictEqual(created.settings, {
        ...settings,
        dotWhenUnmuted: "list-only",
        postsPerHour: 100,
        banner: { size: "off", color: "neutral", priority: "normal" },
      });
      assert.strictEqual(created.latestPostAt, null);
      assert.strictEqual(created.readThroughPostId, null);
      assert.strictEqual(created.postsRevision, 0);
      assert.deepStrictEqual(yield* service.pageChannel({ channelId: created.id }), {
        posts: [],
        nextCursor: null,
      });
      for (const [name, reason] of [
        ["BUILD REPORTS", "channel-name-taken"],
        ["Build-Reports", "channel-name-taken"],
        ["ALERTS!", "channel-name-reserved"],
      ] as const) {
        const error = yield* service
          .dispatchChannel({ type: "channel.create", name }, author)
          .pipe(Effect.flip);
        assert.strictEqual(error.reason, reason);
      }
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "retains unacknowledged posts past age and count limits and prunes by surviving rows",
  () =>
    Effect.gen(function* () {
      const service = yield* Service.NotificationService;
      const sql = yield* SqlClient.SqlClient;
      const author = { kind: "user", id: "test" } as const;
      const name = "Escalations";
      const first = yield* service.postChannel(
        { name, title: "Old alert", outcome: "warn" },
        author,
      );
      const channel = (yield* service.listChannels()).find((item) => item.id === first.channelId);
      if (!channel) return yield* Effect.die("Expected the feed");
      const channelId = channel.id;
      yield* service.dispatchChannel(
        {
          type: "channel.set-settings",
          channelId,
          settings: { ...channel.settings, mustAcknowledge: true, historyDays: 1 },
        },
        author,
      );
      yield* TestClock.adjust(Duration.days(2));
      yield* sql`UPDATE channels SET last_sequence = 600 WHERE id = ${channelId}`;
      yield* service.postChannel({ name, title: "Recent post" }, author);
      assert.strictEqual(
        (yield* service.listChannels()).find((item) => item.id === channelId)?.unacknowledgedCount,
        2,
      );
      assert.strictEqual(
        (yield* service.listChannels()).find((item) => item.id === channelId)?.unreadHasIssues,
        true,
      );
      assert.lengthOf((yield* service.pageChannel({ channelId })).posts, 2);
      yield* service.dispatchChannel(
        {
          type: "channel.set-settings",
          channelId,
          settings: { ...channel.settings, mustAcknowledge: false, historyDays: 90 },
        },
        author,
      );
      yield* service.postChannel({ name, title: "Post across the cursor gap" }, author);
      assert.lengthOf((yield* service.pageChannel({ channelId })).posts, 3);
      yield* service.dispatchChannel(
        {
          type: "channel.set-settings",
          channelId,
          settings: { ...channel.settings, historyDays: 1 },
        },
        author,
      );
      assert.lengthOf((yield* service.pageChannel({ channelId })).posts, 2);
    }).pipe(Effect.provide(testLayer)),
);

it.effect("counts only active Alerts and resurfaces repeats after a read marker", () =>
  Effect.gen(function* () {
    const service = yield* Service.NotificationService;
    const author = { kind: "user", id: "test" } as const;
    const input = { ...raiseInput(agent("thread"), "Urgent issue"), severity: "critical" as const };
    yield* service.raise(input);
    const [alerts] = yield* service.listChannels();
    if (!alerts) return yield* Effect.die("Expected Alerts");
    const channelId = alerts.id;
    const [post] = (yield* service.pageChannel({ channelId })).posts;
    if (!post) return yield* Effect.die("Expected an alert");
    const target = { type: "channel.post-action", channelId, postId: post.id } as const;
    assert.isFalse(isChannelDispatch({ ...target, action: { type: "snooze", until: "tomorrow" } }));
    for (const [action, count] of [
      [{ type: "snooze", until: "1970-01-01T01:00:00.000Z" }, 0],
      [{ type: "unsnooze" }, 1],
      [{ type: "dismiss" }, 0],
      [{ type: "restore" }, 1],
    ] as const) {
      yield* service.dispatchChannel({ ...target, action }, author);
      const [summary] = yield* service.listChannels();
      assert.strictEqual(summary?.unreadCount, count);
      assert.strictEqual(summary?.unacknowledgedAlerts?.urgent, count);
      assert.lengthOf(
        (yield* service.pageChannel({ channelId, unacknowledged: true })).posts,
        count,
      );
    }
    yield* service.dispatchChannel(
      { type: "channel.mark-read", channelId, postId: post.id },
      author,
    );
    const [read] = yield* service.listChannels();
    assert.strictEqual(read?.readThroughPostId, post.id);
    assert.strictEqual(read?.unacknowledgedAlerts?.urgent, 1);
    const stillWaiting = yield* service.pageChannel({ channelId, unacknowledged: true });
    assert.deepStrictEqual(
      stillWaiting.posts.map(({ id, acknowledgedAt }) => [id, acknowledgedAt]),
      [[post.id, null]],
    );
    yield* service.markAllRead();
    assert.strictEqual((yield* service.listChannels())[0]?.unreadCount, 0);
    // Its incident goes on, so a repeat stays read until the incident is over.
    yield* service.raise(input);
    assert.strictEqual((yield* service.listChannels())[0]?.unreadCount, 0);
    yield* service.dispatchChannel({ ...target, action: { type: "end-incident" } }, author);
    yield* service.raise(input);
    const [repeated] = yield* service.listChannels();
    assert.strictEqual(repeated?.readThroughPostId, post.id);
    assert.strictEqual(repeated?.unreadCount, 1);
    // Clients read past a dismissed alert, so one that calls again has to wait for the user by itself.
    const important = {
      ...raiseInput(agent("other"), "Important issue"),
      severity: "warning" as const,
    };
    yield* service.raise(important);
    const { posts } = yield* service.pageChannel({ channelId });
    const newest = posts[0]!.id;
    for (const { id: postId } of posts)
      yield* service.dispatchChannel(
        { ...target, postId, action: { type: postId === post.id ? "acknowledge" : "dismiss" } },
        author,
      );
    yield* service.dispatchChannel(
      { type: "channel.mark-read", channelId, postId: newest },
      author,
    );
    const waiting = Effect.map(service.listChannels(), ([channel]) => {
      assert.strictEqual(channel?.readThroughPostId, newest);
      return [channel?.unacknowledgedAlerts, channel?.unreadCount];
    });
    assert.deepStrictEqual(yield* waiting, [{ urgent: 0, important: 0 }, 0]);
    yield* service.raise(important);
    assert.deepStrictEqual(yield* waiting, [{ urgent: 0, important: 1 }, 1]);
    // The open incident of the urgent one calls only when the user is newly needed.
    yield* service.raise(input);
    assert.deepStrictEqual(yield* waiting, [{ urgent: 0, important: 1 }, 1]);
    yield* service.raise({ ...input, need: "Restart it" });
    assert.deepStrictEqual(yield* waiting, [{ urgent: 1, important: 1 }, 2]);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("never reads past a snoozed alert, whatever a device asks for", () =>
  Effect.gen(function* () {
    const service = yield* Service.NotificationService;
    const author = { kind: "user", id: "test" } as const;
    for (const title of ["One", "Two", "Three"])
      yield* service.raise(raiseInput(agent(title), `Issue ${title}`));
    const [alerts] = yield* service.listChannels();
    const channelId = alerts!.id;
    const [three, two, one] = (yield* service.pageChannel({ channelId })).posts;
    const act = (
      postId: number,
      action: Extract<ChannelDispatchInput, { type: "channel.post-action" }>["action"],
    ) =>
      service.dispatchChannel({ type: "channel.post-action", channelId, postId, action }, author);
    const read = (postId: number) =>
      service.dispatchChannel({ type: "channel.mark-read", channelId, postId }, author).pipe(
        Effect.andThen(service.listChannels()),
        Effect.map(([channel]) => channel?.readThroughPostId),
      );
    // Snoozed on one device while another one still shows it as waiting.
    yield* act(two!.id, { type: "snooze", until: "1970-01-01T01:00:00.000Z" });
    assert.strictEqual(yield* read(three!.id), one!.id);
    yield* service.markAllRead();
    assert.strictEqual((yield* service.listChannels())[0]?.readThroughPostId, one!.id);
    yield* TestClock.adjust("1 hour");
    assert.strictEqual(yield* read(three!.id), three!.id);
    // What arrives late moves nothing back, and neither does a snooze of a read alert.
    yield* act(one!.id, { type: "snooze", until: "1970-01-01T03:00:00.000Z" });
    assert.strictEqual(yield* read(one!.id), three!.id);
  }).pipe(Effect.provide(testLayer)),
);

/** A channel with `count` posts of a script, and shorthands for what a test does to it. */
const reports = (count: number) =>
  Effect.gen(function* () {
    const service = yield* Service.NotificationService;
    const user = { kind: "user", id: "test" } as const;
    const script = { kind: "system", id: "script" } as const;
    let channelId!: Channel["id"];
    for (let index = 1; index <= count; index++)
      channelId = (yield* service.postChannel({ name: "Reports", title: `Post ${index}` }, script))
        .channelId;
    const channel = service
      .listChannels()
      .pipe(Effect.map((channels) => channels.find(({ id }) => id === channelId)!));
    return {
      service,
      user,
      channelId,
      dispatch: (input: ChannelDispatchInput) => service.dispatchChannel(input, user),
      /** What was on a screen, with the marks the app saw there. */
      saw: (...posts: ReadonlyArray<{ readonly postId: number; readonly mark?: number }>) =>
        service.dispatchChannel({ type: "channel.mark-seen", channelId, posts }, user),
      mark: (postId: number, seen: boolean) =>
        service.dispatchChannel({ type: "channel.mark-post", channelId, postId, seen }, user),
      markOf: (postId: number) =>
        channel.pipe(
          Effect.map(({ unreadPosts }) => unreadPosts!.find((post) => post.postId === postId)!),
        ),
      readTo: (postId: number, everything?: true) =>
        service.dispatchChannel(
          { type: "channel.mark-read", channelId, postId, ...(everything ? { everything } : {}) },
          user,
        ),
      /** Position, posts read ahead of it, posts marked unread, how many are new, and what older apps count. */
      state: channel.pipe(
        Effect.map(({ readThroughPostId, seenPosts, unreadPosts, newPostCount, unreadCount }) => [
          readThroughPostId,
          seenPosts,
          unreadPosts?.map(({ postId }) => postId),
          newPostCount,
          unreadCount,
        ]),
      ),
    };
  });
const posts = (...ids: ReadonlyArray<number>) => ids.map((postId) => ({ postId }));

it.effect("reads single posts and moves the position as far as nothing unread is left", () =>
  Effect.gen(function* () {
    const { saw, state } = yield* reports(6);
    assert.deepStrictEqual(yield* state, [null, [], [], 6, 6]);
    yield* saw(...posts(3, 5));
    assert.deepStrictEqual(yield* state, [null, [3, 5], [], 4, 4]);
    yield* saw(...posts(1, 2));
    assert.deepStrictEqual(yield* state, [3, [5], [], 2, 2]);
    yield* saw(...posts(4));
    assert.deepStrictEqual(yield* state, [5, [], [], 1, 1]);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("reads a post marked as unread only for an app that saw that very mark", () =>
  Effect.gen(function* () {
    const { saw, mark, markOf, readTo, state } = yield* reports(5);
    yield* readTo(4);
    yield* mark(2, false);
    // Older apps, which could not find it, do not count it.
    assert.deepStrictEqual(yield* state, [4, [], [2], 2, 1]);
    // Another device had it on screen before that, and its word arrives late.
    yield* saw({ postId: 2 });
    assert.deepStrictEqual(yield* state, [4, [], [2], 2, 1]);
    // One that saw an earlier mark, while the user marked it once more, says nothing about this one.
    const earlier = yield* markOf(2);
    yield* mark(2, true);
    yield* mark(2, false);
    yield* saw(earlier);
    assert.deepStrictEqual(yield* state, [4, [], [2], 2, 1]);
    yield* saw(yield* markOf(2));
    assert.deepStrictEqual(yield* state, [4, [], [], 1, 1]);
    // By hand the later action wins, also for a post after the position.
    yield* saw({ postId: 5 });
    yield* mark(5, false);
    assert.deepStrictEqual(yield* state, [5, [], [5], 1, 0]);
    yield* mark(5, true);
    assert.deepStrictEqual(yield* state, [5, [], [], 0, 0]);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("keeps what was marked unread when an app reads past it, until all is marked read", () =>
  Effect.gen(function* () {
    const { mark, readTo, state } = yield* reports(60);
    yield* readTo(40);
    for (const id of [10, 35, 55]) yield* mark(id, false);
    // As today's phone app does for what was on its screen. A late one moves nothing back.
    yield* readTo(50);
    assert.deepStrictEqual(yield* state, [50, [], [10, 35, 55], 12, 10]);
    yield* readTo(20);
    assert.deepStrictEqual(yield* state, [50, [], [10, 35, 55], 12, 10]);
    yield* readTo(60);
    assert.deepStrictEqual(yield* state, [60, [], [10, 35, 55], 3, 0]);
    yield* readTo(60, true);
    assert.deepStrictEqual(yield* state, [60, [], [], 0, 0]);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("counts alerts to read apart from those that wait, and leaves out sleeping ones", () =>
  Effect.gen(function* () {
    const service = yield* Service.NotificationService;
    const user = { kind: "user", id: "test" } as const;
    for (const title of ["One", "Two", "Three"])
      yield* service.raise(raiseInput(agent(title), `Issue ${title}`));
    const channelId = (yield* service.listChannels())[0]!.id;
    const [three, two, one] = (yield* service.pageChannel({ channelId })).posts;
    const dispatch = (input: ChannelDispatchInput) => service.dispatchChannel(input, user);
    /** Position, posts read ahead, how many to read, how many wait. */
    const state = service
      .listChannels()
      .pipe(
        Effect.map(([alerts]) => [
          alerts?.readThroughPostId,
          alerts?.seenPosts,
          alerts?.newPostCount,
          alerts?.unreadCount,
        ]),
      );
    const snooze = (postId: number, until: string) =>
      dispatch({
        type: "channel.post-action",
        channelId,
        postId,
        action: { type: "snooze", until },
      });
    // Dealt with on another device, but nobody read it.
    yield* dispatch({
      type: "channel.post-action",
      channelId,
      postId: one!.id,
      action: { type: "acknowledge" },
    });
    assert.deepStrictEqual(yield* state, [null, [], 3, 2]);
    yield* snooze(two!.id, "1970-01-01T01:00:00.000Z");
    yield* dispatch({
      type: "channel.mark-seen",
      channelId,
      posts: posts(two!.id, three!.id),
    });
    assert.deepStrictEqual(yield* state, [null, [three!.id], 1, 1]);
    yield* dispatch({ type: "channel.mark-read", channelId, postId: three!.id, everything: true });
    assert.deepStrictEqual(yield* state, [one!.id, [three!.id], 0, 1]);
    // It wakes while Catch up is still open. The user decided before that.
    yield* TestClock.adjust("61 minutes");
    yield* dispatch({
      type: "channel.mark-read",
      channelId,
      postId: three!.id,
      everything: true,
      decidedMsAgo: 2 * 60_000,
    });
    assert.deepStrictEqual(yield* state, [one!.id, [three!.id], 1, 2]);
    yield* dispatch({ type: "channel.mark-seen", channelId, posts: posts(two!.id) });
    assert.deepStrictEqual(yield* state, [three!.id, [], 0, 2]);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("tells apps that nothing is read yet, also after the only alert was acknowledged", () =>
  Effect.gen(function* () {
    const service = yield* Service.NotificationService;
    yield* service.raise(raiseInput(agent("One"), "Issue One"));
    const channelId = (yield* service.listChannels())[0]!.id;
    const [one] = (yield* service.pageChannel({ channelId })).posts;
    yield* service.dispatchChannel(
      {
        type: "channel.post-action",
        channelId,
        postId: one!.id,
        action: { type: "acknowledge" },
      },
      { kind: "user", id: "test" },
    );
    // As an app receives it. A position that is absent would say that all is read.
    const [alerts] = yield* encodeList(yield* service.listChannels()).pipe(
      Effect.flatMap(decodeList),
    );
    assert.deepInclude(alerts, { unreadCount: 0, newPostCount: 1, readThroughPostId: null });
    const state = channelReadState(alerts!);
    assert.isFalse(isPostRead(one!.id, state));
  }).pipe(Effect.provide(testLayer)),
);

it.effect("keeps an alert marked as unread when the older inbox marks all as read", () =>
  Effect.gen(function* () {
    const service = yield* Service.NotificationService;
    const user = { kind: "user", id: "test" } as const;
    for (const title of ["One", "Two"])
      yield* service.raise(raiseInput(agent(title), `Issue ${title}`));
    const channelId = (yield* service.listChannels())[0]!.id;
    const [, one] = (yield* service.pageChannel({ channelId })).posts;
    const postId = one!.id;
    yield* service.dispatchChannel(
      { type: "channel.post-action", channelId, postId, action: { type: "acknowledge" } },
      user,
    );
    yield* service.dispatchChannel(
      { type: "channel.mark-post", channelId, postId, seen: false },
      user,
    );
    assert.strictEqual((yield* service.markAllRead()).count, 1);
    const [alerts] = yield* service.listChannels();
    assert.deepStrictEqual(
      alerts?.unreadPosts?.map((post) => post.postId),
      [postId],
    );
  }).pipe(Effect.provide(testLayer)),
);

it.effect("keeps saved posts and open to-dos past the channel's limits, whoever saved them", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const { service, dispatch, channelId } = yield* reports(5);
    const flag = (postId: number, type: "flag" | "unflag") =>
      dispatch({ type: "channel.post-action", channelId, postId, action: { type } });
    const kept = service
      .pageChannel({ channelId })
      .pipe(Effect.map(({ posts }) => posts.map(({ id, mark, flagged }) => [id, mark, flagged])));
    const bookmark = (postId: number, todo: 0 | 1, doneAt: string | null) =>
      sql`INSERT INTO message_bookmarks
        (bookmark_id, thread_id, message_id, passage_key, role, excerpt, todo, flagged_at, done_at)
        VALUES (${`b${postId}`}, ${`channel:${channelId}`}, ${`channel-post:${channelId}:${postId}`},
          '', 'assistant', 'Post', ${todo}, '1970-01-01', ${doneAt})`;
    yield* flag(1, "flag");
    yield* flag(2, "flag");
    yield* flag(2, "unflag");
    yield* bookmark(3, 1, null);
    yield* bookmark(4, 1, "1970-01-01");
    // An older build knows nothing but this column.
    yield* sql`UPDATE notifications SET flagged = 1 WHERE channel_sequence = 5`;
    assert.deepStrictEqual(yield* kept, [
      [5, "saved", true],
      [4, "done", false],
      [3, "todo", false],
      [2, undefined, false],
      [1, "saved", true],
    ]);
    yield* sql`UPDATE notifications SET flagged = 0 WHERE channel_sequence = 5`;
    // Saving a to-do makes it a saved one, and taking a saved one as a to-do ends that.
    yield* sql`UPDATE message_bookmarks SET todo = 1 WHERE message_id LIKE '%:1'`;
    assert.deepStrictEqual((yield* kept).at(-1), [1, "todo", false]);
    yield* sql`UPDATE notifications SET flagged = 1 WHERE channel_sequence = 1`;
    assert.lengthOf(yield* sql`SELECT 1 FROM message_bookmarks`, 3);
    yield* TestClock.adjust("100 days");
    yield* service.postChannel({ name: "Reports", title: "Later" }, { kind: "system", id: "s" });
    assert.deepStrictEqual(yield* kept, [
      [6, undefined, false],
      [3, "todo", false],
      [1, "saved", true],
    ]);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("projects outside Alerts for legacy clients and withdraws deleted and muted items", () =>
  Effect.gen(function* () {
    const service = yield* Service.NotificationService;
    const author = { kind: "system", id: "fixture" } as const;
    const report = yield* service.postChannel(
      { name: "Alerts", title: "Script alert", importance: "urgent" },
      author,
    );
    yield* service.postChannel({ name: "Feed", title: "Ordinary report" }, author);
    const events = yield* subscribe;
    const first = yield* Queue.take(events);
    assert.strictEqual(first.unreadCount, 1);
    const [outside] = first.items;
    if (!outside) return yield* Effect.die("Expected the outside alert");
    assert.strictEqual(outside.title, "fixture: Script alert");
    assert.strictEqual(outside.source.kind, "automation");
    assert.strictEqual(outside.threadId, null);
    yield* service.update({ ids: [outside.id], action: { type: "read" } });
    yield* Queue.take(events);
    const channelPost = (yield* service.pageChannel({
      channelId: report.channelId,
      notificationId: outside.id,
    })).posts[0];
    assert.deepStrictEqual(channelPost?.author, author);
    assert.strictEqual(channelPost?.title, "Script alert");
    assert.isNotNull(channelPost?.acknowledgedAt);
    yield* service.dispatchChannel(
      {
        type: "channel.post-action",
        channelId: report.channelId,
        postId: report.id,
        action: { type: "acknowledge" },
      },
      { kind: "user", id: "owner" },
    );
    yield* Queue.take(events);
    yield* service.update({ ids: [outside.id], action: { type: "unread" } });
    yield* Queue.take(events);
    const unread = (yield* service.pageChannel({ channelId: report.channelId, postId: report.id }))
      .posts[0];
    assert.strictEqual(unread?.acknowledgedAt, null);
    assert.strictEqual(unread?.acknowledgedBy, null);

    yield* service.update({
      ids: [outside.id],
      action: { type: "snooze", until: "1970-01-01T01:00:00.000Z" },
    });
    yield* Queue.take(events);
    assert.strictEqual(
      (yield* service.pageChannel({ channelId: report.channelId, postId: report.id })).posts[0]
        ?.alert?.snoozedUntil,
      "1970-01-01T01:00:00.000Z",
    );
    yield* service.update({ ids: [outside.id], action: { type: "dismiss" } });
    yield* Queue.take(events);
    const old = yield* service.raise(raiseInput(agent("thread"), "Agent alert"));
    yield* Queue.take(events);
    const [legacyPost] = (yield* service.pageChannel({
      channelId: report.channelId,
      notificationId: old.notification.id,
    })).posts;
    if (!legacyPost) return yield* Effect.die("Expected a legacy alert");
    yield* service.dispatchChannel(
      {
        type: "channel.post-action",
        channelId: report.channelId,
        postId: legacyPost.id,
        action: { type: "delete" },
      },
      author,
    );
    const refreshed = yield* Queue.take(events);
    assert.strictEqual(refreshed.type, "snapshot");
    assert.deepStrictEqual(
      refreshed.items.map((item) => item.id),
      [outside.id],
    );
    const revived = yield* service.raise(raiseInput(agent("other"), "Another alert"));
    assert.deepStrictEqual(
      (yield* Queue.take(events)).items.map((item) => item.id),
      [revived.notification.id],
    );
    const [alerts] = yield* service.listChannels();
    if (!alerts) return yield* Effect.die("Expected Alerts settings");
    yield* service.dispatchChannel(
      {
        type: "channel.set-settings",
        channelId: alerts.id,
        settings: { ...alerts.settings, unreadDot: "muted" },
      },
      author,
    );
    const muted = yield* Queue.take(events);
    assert.strictEqual(muted.type, "snapshot");
    assert.deepStrictEqual(muted.items, []);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("limits channel creation and every sender's posts per feed and per Alerts hour", () =>
  Effect.gen(function* () {
    const service = yield* Service.NotificationService;
    const author = { kind: "system", id: "automation" } as const;
    const other = { kind: "system", id: "other automation" } as const;
    const feed = { name: "Feed", title: "Report" };
    const alert = { name: "Alerts", title: "Urgent", importance: "urgent" as const };
    for (let index = 0; index < 50; index++) {
      yield* service.postChannel(feed, author);
      yield* service.postChannel(feed, other);
    }
    // The first of them leaves the hour in 17 and a half minutes.
    yield* TestClock.adjust("2550 seconds");
    const refusedFeed = yield* service.postChannel(feed, other).pipe(Effect.flip);
    assert.strictEqual(refusedFeed.reason, "rate-limited");
    assert.strictEqual(
      refusedFeed.message,
      "Feed takes at most 100 posts an hour. Try again in 18 minutes.",
    );
    for (let index = 0; index < 19; index++) yield* service.postChannel(alert, author);
    yield* service.postChannel(alert, other);
    const refusedAlert = yield* service.postChannel(alert, other).pipe(Effect.flip);
    assert.strictEqual(
      refusedAlert.message,
      "Alerts takes at most 20 posts an hour. Try again in 60 minutes.",
    );
    for (let index = 0; index < 98; index++) {
      yield* service.dispatchChannel({ type: "channel.create", name: `Fixture ${index}` }, author);
    }
    assert.strictEqual(
      (yield* service.postChannel({ ...feed, name: "Overflow" }, other).pipe(Effect.flip)).reason,
      "channel-limit",
    );
    assert.strictEqual(
      (yield* service
        .dispatchChannel({ type: "channel.create", name: "Overflow" }, other)
        .pipe(Effect.flip)).reason,
      "channel-limit",
    );
    // Made by its first post or by hand, a channel shows at the Feed button and stays silent.
    const made = (yield* service.listChannels()).filter(
      ({ slug }) => slug === "feed" || slug === "fixture-3",
    );
    assert.deepStrictEqual(
      made.map(({ settings }) => [settings.unreadDot, settings.notify]),
      [
        ["bell-and-list", "never"],
        ["bell-and-list", "never"],
      ],
    );
    yield* TestClock.adjust("1 hour");
    yield* service.postChannel(feed, author);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("deduplicates script alerts per author without downgrading urgent repeats", () =>
  Effect.gen(function* () {
    const service = yield* Service.NotificationService;
    const author = { kind: "system", id: "local script" } as const;
    const input = {
      name: "Alerts",
      title: "Build failed",
      importance: "urgent",
      dedupeKey: "build",
    } as const;
    const first = yield* service.postChannel(input, author, { sourceIdentity: "mcp:client-a" });
    const repeat = yield* service.postChannel(
      { ...input, title: "Build failed again", importance: "important" },
      { ...author, id: "Renamed label" },
      { sourceIdentity: "mcp:client-a" },
    );
    assert.strictEqual(repeat.id, first.id);
    assert.strictEqual(repeat.alert?.repeatCount, 1);
    assert.strictEqual(repeat.alert?.importance, "urgent");
    assert.strictEqual(repeat.title, "Build failed again");
    const other = yield* service.postChannel(input, author, { sourceIdentity: "mcp:client-b" });
    assert.notStrictEqual(other.id, first.id);
    yield* TestClock.adjust("24 hours");
    const later = yield* service.postChannel(input, author, { sourceIdentity: "mcp:client-a" });
    assert.strictEqual(later.id, first.id);
    yield* service.resolveAlert({ dedupeKey: "build", title: "Build works" }, "mcp:client-a");
    const next = yield* service.postChannel(input, author, { sourceIdentity: "mcp:client-a" });
    assert.notStrictEqual(next.id, first.id);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("folds a sender's unchanged linked report into its latest post for that link", () =>
  Effect.gen(function* () {
    const service = yield* Service.NotificationService;
    const author = { kind: "system", id: "ci" } as const;
    const options = { sourceIdentity: "mcp:ci" };
    const report = {
      name: "Builds",
      title: "main is green",
      body: "All checks passed.",
      outcome: "ok",
      link: "https://ci.example.test/runs/1",
      linkLabel: "Run 1",
    } as const;
    const first = yield* service.postChannel(report, author, options);
    yield* service.dispatchChannel(
      {
        type: "channel.post-action",
        channelId: first.channelId,
        postId: first.id,
        action: { type: "flag" },
      },
      author,
    );
    yield* service.dispatchChannel(
      {
        type: "channel.post-action",
        channelId: first.channelId,
        postId: first.id,
        action: { type: "acknowledge" },
      },
      author,
    );
    yield* service.dispatchChannel(
      { type: "channel.mark-read", channelId: first.channelId, postId: first.id },
      author,
    );
    yield* TestClock.adjust("10 minutes");
    const unrelated = yield* service.postChannel(
      { ...report, link: "https://ci.example.test/runs/2" },
      author,
      options,
    );
    yield* TestClock.adjust("10 minutes");
    const revision = () =>
      service
        .listChannels()
        .pipe(
          Effect.map((channels) => channels.find((c) => c.id === first.channelId)?.postsRevision),
        );
    const before = yield* revision();
    const repeat = yield* service.postChannel(report, author, options);
    assert.isAbove((yield* revision()) ?? 0, before ?? 0);

    assert.strictEqual(repeat.id, first.id);
    assert.strictEqual(repeat.createdAt, first.createdAt);
    assert.deepStrictEqual(repeat.repeat, {
      occurrences: 2,
      lastSeenAt: DateTime.formatIso(yield* DateTime.now),
    });
    assert.strictEqual(repeat.flagged, true);
    assert.notStrictEqual(repeat.acknowledgedAt, null);
    assert.strictEqual(repeat.link, report.link);
    const page = yield* service.pageChannel({ channelId: first.channelId });
    assert.deepStrictEqual(
      page.posts.map((post) => [post.id, post.repeat?.occurrences]),
      [
        [unrelated.id, undefined],
        [first.id, 2],
      ],
    );
    const [channel] = (yield* service.listChannels()).filter((c) => c.id === first.channelId);
    assert.strictEqual(channel?.unreadCount, 1);
  }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "posts a changed linked report anew and never folds across senders or unlinked posts",
  () =>
    Effect.gen(function* () {
      const service = yield* Service.NotificationService;
      const ci = { kind: "system", id: "ci" } as const;
      const report = {
        name: "Builds",
        title: "main is green",
        outcome: "ok",
        link: "https://ci.example.test/runs/1",
      } as const;
      const post = (
        input: Parameters<typeof service.postChannel>[0],
        author: Parameters<typeof service.postChannel>[1] = ci,
        options: Parameters<typeof service.postChannel>[2] = { sourceIdentity: "mcp:ci" },
      ) => service.postChannel(input, author, options);
      const a = yield* post(report);
      const b = yield* post({ ...report, outcome: "fail", title: "main is red" });
      const backToA = yield* post(report);
      assert.notStrictEqual(b.id, a.id);
      assert.notStrictEqual(backToA.id, a.id);
      assert.notStrictEqual(backToA.id, b.id);
      for (const changed of [
        { ...report, title: "main is still green" },
        { ...report, body: "Now with a body." },
        { ...report, linkLabel: "Run" },
        { ...report, outcome: "warn" as const },
      ]) {
        const result = yield* post(changed);
        assert.strictEqual(result.repeat, undefined);
        yield* post(report);
      }
      const otherClient = yield* post(report, ci, { sourceIdentity: "mcp:other" });
      const agentPost = yield* post(report, { kind: "agent", id: "thread-1" }, {});
      const otherAgent = yield* post(report, { kind: "agent", id: "thread-2" }, {});
      const granted = yield* post(report, ci, {
        sourceIdentity: "mcp:ci",
        feedGrant: { key: "grant-session", channels: ["builds"] },
      });
      assert.strictEqual(
        new Set([otherClient.id, agentPost.id, otherAgent.id, granted.id, backToA.id]).size,
        5,
      );
      const agentRepeat = yield* post(report, { kind: "agent", id: "thread-1" }, {});
      assert.strictEqual(agentRepeat.id, agentPost.id);
      const unlinked = { name: "Builds", title: "plain note" } as const;
      const firstNote = yield* post(unlinked);
      const secondNote = yield* post(unlinked);
      assert.notStrictEqual(secondNote.id, firstNote.id);
      assert.strictEqual(secondNote.repeat, undefined);
      yield* TestClock.adjust("24 hours");
      const nextDay = yield* post(report, { kind: "agent", id: "thread-1" }, {});
      assert.notStrictEqual(nextDay.id, agentPost.id);
      assert.strictEqual(nextDay.repeat, undefined);
    }).pipe(Effect.provide(testLayer)),
);

it.effect("only publishes visible alert changes to channel subscribers", () =>
  Effect.gen(function* () {
    const service = yield* Service.NotificationService;
    const events = yield* Queue.unbounded<ChannelList>();
    yield* Stream.runForEach(service.subscribeChannels(), (channels) =>
      Queue.offer(events, channels),
    ).pipe(Effect.forkScoped);
    assert.strictEqual((yield* Queue.take(events))[0]?.unreadCount, 0);
    yield* service.raise({
      ...raiseInput(agent("verification"), "Pending alert"),
      verification: { status: "pending" },
    });
    yield* service.raise(raiseInput(agent("visible"), "Visible alert"));
    assert.strictEqual((yield* Queue.take(events))[0]?.unreadCount, 1);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("keeps cursors stable across concurrent posts, deletions, and channel renames", () =>
  Effect.gen(function* () {
    const service = yield* Service.NotificationService;
    const author = { kind: "user", id: "test" } as const;
    const name = "Build Reports";
    const posts = yield* Effect.forEach(
      [1, 2, 3],
      (index) => service.postChannel({ name, title: `Build ${index}` }, author),
      { concurrency: "unbounded" },
    );
    const channelId = posts[0]!.channelId;
    assert.deepStrictEqual(new Set(posts.map((post) => post.channelId)), new Set([channelId]));
    const first = yield* service.pageChannelByName("build-reports", { limit: 1 });
    const postId = first.nextCursor;
    if (postId === null) return yield* Effect.die("Expected a cursor");
    const action = { type: "channel.post-action", channelId, postId } as const;
    for (const type of ["flag", "acknowledge", "unflag", "unacknowledge"] as const) {
      yield* service.dispatchChannel({ ...action, action: { type } }, author);
    }
    const [reset] = (yield* service.pageChannel({ channelId, postId })).posts;
    assert.strictEqual(reset?.flagged, false);
    assert.strictEqual(reset?.acknowledgedAt, null);
    const refused = yield* service
      .dispatchChannel(
        {
          ...action,
          action: { type: "snooze", until: "1970-01-01T01:00:00.000Z" },
        },
        author,
      )
      .pipe(Effect.flip);
    assert.strictEqual(refused.reason, "invalid-input");
    yield* service.dispatchChannel({ ...action, action: { type: "delete" } }, author);
    yield* service.postChannel({ name, title: "Newer build" }, author);
    const older = yield* service.pageChannel({ channelId, before: postId });
    assert.deepStrictEqual(
      older.posts.map((post) => post.id),
      [2, 1],
    );
    const other = yield* service.postChannel({ name: "Other", title: "Other report" }, author);
    yield* service.dispatchChannel({ type: "channel.rename", channelId, name: "CI" }, author);
    assert.strictEqual(
      (yield* service.pageChannelByName("CI", { limit: 1 })).posts[0]?.channelId,
      channelId,
    );
    const collision = yield* service
      .dispatchChannel(
        {
          type: "channel.rename",
          channelId: other.channelId,
          name: "Build Reports",
        },
        author,
      )
      .pipe(Effect.flip);
    assert.strictEqual(collision.reason, "channel-name-taken");
    const [alerts] = yield* service.listChannels();
    if (!alerts) return yield* Effect.die("Expected Alerts");
    const builtIn = yield* service
      .dispatchChannel(
        {
          type: "channel.rename",
          channelId: alerts.id,
          name: "Renamed",
        },
        author,
      )
      .pipe(Effect.flip);
    assert.strictEqual(builtIn.reason, "channel-name-reserved");
    yield* service.dispatchChannel({ type: "channel.delete", channelId }, author);
    assert.lengthOf((yield* service.pageChannel({ channelId })).posts, 0);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("prunes expired ordinary history when the next report is posted", () =>
  Effect.gen(function* () {
    const service = yield* Service.NotificationService;
    const author = { kind: "user", id: "test" } as const;
    const name = "Daily feed";
    const old = yield* service.postChannel({ name, title: "Expired" }, author);
    yield* TestClock.adjust(Duration.days(91));
    const fresh = yield* service.postChannel({ name, title: "Current" }, author);
    const sql = yield* SqlClient.SqlClient;
    const rows =
      yield* sql`SELECT channel_sequence FROM notifications WHERE channel_id = ${fresh.channelId}`;
    assert.strictEqual(fresh.channelId, old.channelId);
    assert.deepStrictEqual(rows, [{ channel_sequence: fresh.id }]);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("permits protected unacknowledged posts above the ordinary cap", () =>
  Effect.gen(function* () {
    const service = yield* Service.NotificationService;
    const sql = yield* SqlClient.SqlClient;
    const author = { kind: "user", id: "test" } as const;
    const name = "Operations";
    const first = yield* service.postChannel({ name, title: "First" }, author);
    const channel = (yield* service.listChannels()).find((item) => item.id === first.channelId);
    if (!channel) return yield* Effect.die("Expected the feed");
    yield* service.dispatchChannel(
      {
        type: "channel.set-settings",
        channelId: channel.id,
        settings: { ...channel.settings, mustAcknowledge: true },
      },
      author,
    );
    yield* sql`WITH RECURSIVE fixture(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM fixture WHERE i < 500)
      INSERT INTO notifications (id, created_at, updated_at, severity, title, source_json, dedupe_key, channel_id)
      SELECT 'fixture:' || i, '1970-01-01T00:00:00.000Z', '1970-01-01T00:00:00.000Z',
        'info', 'Pending', '{"kind":"report","authorKind":"user","authorId":"test"}',
        'fixture:' || i, ${channel.id} FROM fixture`;
    yield* service.postChannel({ name, title: "Latest" }, author);
    const retained = (yield* service.listChannels()).find((item) => item.id === channel.id);
    assert.strictEqual(retained?.unacknowledgedCount, 502);
    assert.lengthOf(
      (yield* service.pageChannel({ channelId: channel.id, postId: first.id })).posts,
      1,
    );
  }).pipe(Effect.provide(testLayer)),
);

it.effect("keeps quiet automation reports visible without raising attention counts", () =>
  Effect.gen(function* () {
    const service = yield* Service.NotificationService;
    const author = { kind: "system", id: "automation" } as const;
    const post = yield* service.postChannel(
      { name: "Quiet", title: "Quiet failure", outcome: "fail" },
      author,
      { suppressNotification: true },
    );
    const channel = (yield* service.listChannels()).find((item) => item.id === post.channelId);
    if (!channel) return yield* Effect.die("Expected the quiet feed");
    yield* service.dispatchChannel(
      {
        type: "channel.set-settings",
        channelId: channel.id,
        settings: {
          ...channel.settings,
          notify: "every-post",
          raiseBell: true,
          mustAcknowledge: true,
        },
      },
      author,
    );
    const summary = (yield* service.listChannels()).find((item) => item.id === post.channelId);
    assert.strictEqual(summary?.unreadCount, 0);
    assert.strictEqual(summary?.unacknowledgedCount, 1);
    assert.strictEqual(summary?.unacknowledgedAttentionCount, 0);
    assert.strictEqual(summary?.unreadHasIssues, false);
    assert.strictEqual(
      (yield* service.pageChannel({ channelId: channel.id })).posts[0]?.notificationSuppressed,
      true,
    );
    assert.lengthOf(
      (yield* service.pageChannel({ channelId: channel.id, unacknowledged: true })).posts,
      1,
    );
    yield* service.dispatchChannel(
      {
        type: "channel.post-action",
        channelId: channel.id,
        postId: post.id,
        action: { type: "acknowledge" },
      },
      author,
    );
    assert.strictEqual(
      (yield* service.listChannels()).find((item) => item.id === channel.id)?.unacknowledgedCount,
      0,
    );
    const legacy = yield* subscribe;
    const snapshot = yield* Queue.take(legacy);
    assert.strictEqual(snapshot.unreadCount, 0);
    assert.isEmpty(snapshot.items);
  }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "refuses posts to a full protected feed, while a full Alerts with acknowledgement off takes P0 and P1",
  () =>
    Effect.gen(function* () {
      const service = yield* Service.NotificationService;
      const sql = yield* SqlClient.SqlClient;
      const author = { kind: "system", id: "fixture" } as const;
      const [alerts] = yield* service.listChannels();
      if (!alerts) return yield* Effect.die("Expected Alerts");
      const feed = yield* service.postChannel({ name: "Escalations", title: "First" }, author);
      const channel = (yield* service.listChannels()).find((item) => item.id === feed.channelId);
      if (!channel) return yield* Effect.die("Expected the feed");
      yield* service.dispatchChannel(
        {
          type: "channel.set-settings",
          channelId: channel.id,
          settings: { ...channel.settings, mustAcknowledge: true },
        },
        author,
      );
      yield* service.dispatchChannel(
        {
          type: "channel.set-settings",
          channelId: alerts.id,
          settings: { ...alerts.settings, mustAcknowledge: false },
        },
        author,
      );
      for (const [id, count] of [
        [alerts.id, 1000],
        [channel.id, 999],
      ] as const) {
        yield* sql`WITH RECURSIVE fixture(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM fixture WHERE i < ${count})
        INSERT INTO notifications (id, created_at, updated_at, severity, title, source_json, dedupe_key, channel_id)
        SELECT ${id} || i, '1970-01-01T00:00:00.000Z', '1970-01-01T00:00:00.000Z',
          'info', 'Pending', '{"kind":"agent","threadId":"fixture"}', ${id} || i, ${id} FROM fixture`;
      }
      for (const outcome of ["none", "warn", "fail"] as const) {
        assert.strictEqual(
          (yield* service
            .postChannel({ name: "Escalations", title: "Overflow", outcome }, author)
            .pipe(Effect.flip)).reason,
          "unacknowledged-limit",
        );
      }
      yield* service.postChannel(
        { name: "Alerts", title: "Overflow", importance: "urgent" as const },
        author,
      );
      yield* service.raise(raiseInput(agent("fixture"), "Legacy alert"));
      yield* service.dispatchChannel(
        {
          type: "channel.post-action",
          channelId: channel.id,
          postId: feed.id,
          action: { type: "acknowledge" },
        },
        author,
      );
      yield* service.postChannel({ name: "Escalations", title: "One slot reopened" }, author);
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "lets P0 and P1 displace older or lower-priority posts from a full Alerts, but never a more urgent one",
  () =>
    Effect.gen(function* () {
      const service = yield* Service.NotificationService;
      const sql = yield* SqlClient.SqlClient;
      const author = { kind: "system", id: "fixture" } as const;
      const [alerts] = yield* service.listChannels();
      if (!alerts) return yield* Effect.die("Expected Alerts");
      yield* TestClock.adjust(Duration.hours(1));
      yield* service.dispatchChannel(
        {
          type: "channel.set-settings",
          channelId: alerts.id,
          settings: { ...alerts.settings, postsPerHour: 5 },
        },
        author,
      );
      const fixture = (id: string, severity: string, minute: number) =>
        sql`INSERT INTO notifications (id, created_at, updated_at, severity, title, source_json, dedupe_key, channel_id)
        VALUES (${id}, ${`1970-01-01T00:0${minute}:00.000Z`}, '1970-01-01T00:00:00.000Z', ${severity},
          'Pending', '{"kind":"agent","threadId":"fixture"}', ${id}, ${alerts.id})`;
      yield* fixture("old-p1", "warning", 1);
      yield* sql`WITH RECURSIVE fixture(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM fixture WHERE i < 998)
        INSERT INTO notifications (id, created_at, updated_at, severity, title, source_json, dedupe_key, channel_id)
        SELECT 'p0-' || i, '1970-01-01T00:02:00.000Z', '1970-01-01T00:00:00.000Z', 'critical', 'Pending',
          '{"kind":"agent","threadId":"fixture"}', 'p0-' || i, ${alerts.id} FROM fixture`;
      yield* fixture("new-p3", "info", 3);
      const dismissed = () =>
        sql<{ id: string }>`SELECT id FROM notifications
          WHERE channel_id = ${alerts.id} AND dismissed_at IS NOT NULL`.pipe(
          Effect.map((rows) => rows.map((row) => row.id)),
        );
      const unacknowledged = () =>
        service
          .listChannels()
          .pipe(
            Effect.map(
              (channels) => channels.find((item) => item.id === alerts.id)?.unacknowledgedCount,
            ),
          );
      const post = (title: string, importance: "urgent" | "important") =>
        service.postChannel({ name: "Alerts", title, importance }, author);
      const refused = (title: string) => post(title, "important").pipe(Effect.flip);

      yield* post("P1 over a newer P3", "important");
      assert.sameMembers(yield* dismissed(), ["new-p3"]);
      const raised = yield* service.raise(raiseInput(agent("fixture"), "P1 from weave_notify"));
      assert.strictEqual(raised.status, "delivered");
      assert.sameMembers(yield* dismissed(), ["new-p3", "old-p1"]);
      yield* post("P0 over P1", "urgent");
      yield* service.raise({
        ...raiseInput(agent("fixture"), "P0 from weave_notify"),
        severity: "critical",
      });
      assert.lengthOf(yield* dismissed(), 4);
      assert.strictEqual(yield* unacknowledged(), 1000);

      assert.strictEqual((yield* refused("P1 over only P0s")).reason, "unacknowledged-limit");
      assert.strictEqual(
        (yield* service.raise(raiseInput(agent("fixture"), "P1 over only P0s")).pipe(Effect.flip))
          ._tag,
        "NotificationInvalidError",
      );
      yield* post("P0 over P0s", "urgent");
      assert.include(yield* dismissed(), "p0-1");

      assert.strictEqual(
        (yield* post("P0 over the sender's hourly limit", "urgent").pipe(Effect.flip)).reason,
        "rate-limited",
      );
      assert.lengthOf(yield* dismissed(), 5);
      assert.strictEqual(yield* unacknowledged(), 1000);
    }).pipe(Effect.provide(testLayer)),
);

// Dedupe keys as weave_notify and a script would write them for these titles.
const notifyKey = (title: string) => `agent:fixture\nfixture\n${title}`;
const scriptKey = (title: string) => `report:system:fixture\n${title}`;
// Fills Alerts to its cap: the named rows first, then P0s.
const fullAlerts = (rows: ReadonlyArray<readonly [string, string, string]>) =>
  Effect.gen(function* () {
    const service = yield* Service.NotificationService;
    const sql = yield* SqlClient.SqlClient;
    const [alerts] = yield* service.listChannels();
    if (!alerts) return yield* Effect.die("Expected Alerts");
    yield* TestClock.adjust(Duration.hours(1));
    for (const [index, [id, severity, dedupeKey]] of rows.entries()) {
      yield* sql`INSERT INTO notifications (id, created_at, updated_at, severity, title, source_json, dedupe_key, channel_id)
        VALUES (${id}, ${`1970-01-01T00:0${index + 1}:00.000Z`}, '1970-01-01T00:00:00.000Z', ${severity},
          'Pending', '{"kind":"agent","threadId":"fixture"}', ${dedupeKey}, ${alerts.id})`;
    }
    yield* sql`WITH RECURSIVE fixture(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM fixture WHERE i < ${1000 - rows.length})
      INSERT INTO notifications (id, created_at, updated_at, severity, title, source_json, dedupe_key, channel_id)
      SELECT 'p0-' || i, '1970-01-01T00:09:00.000Z', '1970-01-01T00:00:00.000Z', 'critical', 'Pending',
        '{"kind":"agent","threadId":"fixture"}', 'p0-' || i, ${alerts.id} FROM fixture`;
    const dismissed = sql<{ id: string }>`SELECT id FROM notifications
      WHERE channel_id = ${alerts.id} AND dismissed_at IS NOT NULL`;
    const unacknowledged = service
      .listChannels()
      .pipe(
        Effect.map(
          (channels) => channels.find((item) => item.id === alerts.id)?.unacknowledgedCount,
        ),
      );
    return { dismissed, unacknowledged };
  });

it.effect("repeats a pending alert at a full Alerts without displacing it or another alert", () =>
  Effect.gen(function* () {
    const service = yield* Service.NotificationService;
    const events = yield* subscribe;
    yield* Queue.take(events);
    const { dismissed } = yield* fullAlerts([
      ["old-p1", "warning", notifyKey("Old P1")],
      ["script-p1", "warning", scriptKey("Script P1")],
    ]);
    const publishesEachIdOnce = Effect.gen(function* () {
      const ids = (yield* Queue.take(events)).items.map((item) => item.id);
      assert.strictEqual(new Set(ids).size, ids.length);
    });
    // The oldest lowest-priority alert is the one repeated, so it is not its own victim.
    const repeated = yield* service.raise(raiseInput(agent("fixture"), "Old P1"));
    assert.strictEqual(repeated.status, "repeat");
    assert.strictEqual(repeated.notification.id, NotificationId.make("old-p1"));
    yield* publishesEachIdOnce;
    const script = yield* service.postChannel(
      { name: "Alerts", title: "Script P1", importance: "important" },
      { kind: "system", id: "fixture" },
    );
    assert.strictEqual(script.alert?.repeatCount, 1);
    yield* publishesEachIdOnce;
    assert.isEmpty(yield* dismissed);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("accepts a P1 repeat of a pending P0 when Alerts holds only P0s", () =>
  Effect.gen(function* () {
    const service = yield* Service.NotificationService;
    const { dismissed, unacknowledged } = yield* fullAlerts([
      ["script-p0", "critical", scriptKey("Script P0")],
      ["notify-p0", "critical", notifyKey("Notify P0")],
    ]);
    yield* service.postChannel(
      { name: "Alerts", title: "Script P0", importance: "important" },
      { kind: "system", id: "fixture" },
    );
    yield* service.raise(raiseInput(agent("fixture"), "Notify P0"));
    assert.isEmpty(yield* dismissed);
    assert.strictEqual(yield* unacknowledged, 1000);
  }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "reschedules a repeated dismissed alert and advances its revision when the snooze ends",
  () =>
    Effect.gen(function* () {
      const service = yield* Service.NotificationService;
      const author = { kind: "system", id: "fixture" } as const;
      const snapshots = yield* Queue.unbounded<ChannelList>();
      yield* Stream.runForEach(service.subscribeChannels(), (channels) =>
        Queue.offer(snapshots, channels),
      ).pipe(Effect.forkScoped);
      yield* Queue.take(snapshots);
      const input = { name: "Alerts", title: "Alert", importance: "important" as const };
      const post = yield* service.postChannel(input, author);
      yield* Queue.take(snapshots);
      const action = {
        type: "channel.post-action",
        channelId: post.channelId,
        postId: post.id,
      } as const;
      yield* service.dispatchChannel(
        {
          ...action,
          action: { type: "snooze", until: "1970-01-01T01:00:00.000Z" },
        },
        author,
      );
      yield* Queue.take(snapshots);
      yield* service.dispatchChannel({ ...action, action: { type: "dismiss" } }, author);
      yield* Queue.take(snapshots);
      yield* service.postChannel(input, author);
      const [snoozed] = yield* Queue.take(snapshots);
      assert.strictEqual(snoozed?.unreadCount, 0);
      yield* TestClock.adjust("1 hour");
      const [awake] = yield* Queue.take(snapshots);
      assert.strictEqual(awake?.unreadCount, 1);
      assert.isAbove(awake?.postsRevision ?? 0, snoozed?.postsRevision ?? 0);
    }).pipe(Effect.provide(testLayer)),
);

it.effect("invalidates pages when aging settings reveal an older retained post", () =>
  Effect.gen(function* () {
    const service = yield* Service.NotificationService;
    const author = { kind: "system", id: "fixture" } as const;
    const post = yield* service.postChannel({ name: "History", title: "Older report" }, author);
    yield* TestClock.adjust(Duration.days(91));
    const previous = (yield* service.listChannels()).find(
      (channel) => channel.id === post.channelId,
    );
    if (!previous) return yield* Effect.die("Expected the feed");
    assert.isEmpty((yield* service.pageChannel({ channelId: post.channelId })).posts);
    yield* service.dispatchChannel(
      {
        type: "channel.set-settings",
        channelId: post.channelId,
        settings: { ...previous.settings, historyDays: 180 },
      },
      author,
    );
    assert.lengthOf((yield* service.pageChannel({ channelId: post.channelId })).posts, 1);
    const current = (yield* service.listChannels()).find(
      (channel) => channel.id === post.channelId,
    );
    assert.isAbove(current?.postsRevision ?? 0, previous.postsRevision ?? 0);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("keeps feed deletions and new muted Alerts off the legacy stream", () =>
  Effect.gen(function* () {
    const service = yield* Service.NotificationService;
    const events = yield* subscribe;
    yield* Queue.take(events);
    const author = { kind: "system", id: "fixture" } as const;
    const record = yield* service.postChannel({ name: "Feed", title: "Report" }, author);
    yield* service.dispatchChannel(
      {
        type: "channel.mark-read",
        channelId: record.channelId,
        postId: record.id,
      },
      author,
    );
    yield* service.dispatchChannel(
      {
        type: "channel.post-action",
        channelId: record.channelId,
        postId: record.id,
        action: { type: "flag" },
      },
      author,
    );
    yield* service.dispatchChannel({ type: "channel.delete", channelId: record.channelId }, author);
    const [alerts] = yield* service.listChannels();
    if (!alerts) return yield* Effect.die("Expected Alerts");
    yield* service.dispatchChannel(
      {
        type: "channel.set-settings",
        channelId: alerts.id,
        settings: { ...alerts.settings, unreadDot: "muted" },
      },
      author,
    );
    const muted = yield* Queue.take(events);
    assert.strictEqual(muted.type, "snapshot");
    yield* service.postChannel(
      { name: "Alerts", title: "Quiet script", importance: "important" },
      author,
    );
    yield* service.dispatchChannel(
      {
        type: "channel.set-settings",
        channelId: alerts.id,
        settings: alerts.settings,
      },
      author,
    );
    const restored = yield* Queue.take(events);
    assert.strictEqual(restored.type, "snapshot");
    assert.deepStrictEqual(
      restored.items.map((item) => item.title),
      ["fixture: Quiet script"],
    );
    const { notification } = yield* service.raise(raiseInput(agent("fixture"), "Legacy alert"));
    const next = yield* Queue.take(events);
    assert.deepStrictEqual(
      next.items.map((item) => item.id),
      [notification.id],
    );
  }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "applies each channel's editable limit to every sender independently of other channels",
  () =>
    Effect.gen(function* () {
      const service = yield* Service.NotificationService;
      const author = { kind: "system", id: "one sender" } as const;
      const other = { kind: "system", id: "another sender" } as const;
      const [alerts] = yield* service.listChannels();
      if (!alerts) return yield* Effect.die("Expected Alerts");
      assert.strictEqual(alerts.settings.postsPerHour, 20);
      yield* service.dispatchChannel(
        {
          type: "channel.set-settings",
          channelId: alerts.id,
          settings: {
            ...alerts.settings,
            mustAcknowledge: false,
            notify: "never",
            raiseBell: false,
            postsPerHour: 1,
          },
        },
        author,
      );
      const first = yield* service.postChannel({ name: "Feed", title: "Feed report" }, author);
      const feed = (yield* service.listChannels()).find(
        (channel) => channel.id === first.channelId,
      );
      if (!feed) return yield* Effect.die("Expected the feed");
      yield* service.dispatchChannel(
        {
          type: "channel.set-settings",
          channelId: feed.id,
          settings: { ...feed.settings, postsPerHour: 1 },
        },
        author,
      );
      const input = { name: "Alerts", title: "Script alert", importance: "important" as const };
      yield* service.postChannel(input, author);
      assert.strictEqual(
        (yield* service.postChannel(input, other).pipe(Effect.flip)).reason,
        "rate-limited",
      );
      assert.strictEqual(
        (yield* service.postChannel({ name: "Feed", title: "Repeat" }, other).pipe(Effect.flip))
          .reason,
        "rate-limited",
      );
      yield* service.postChannel({ name: "Other feed", title: "First report" }, author);
      assert.deepStrictEqual((yield* service.listChannels())[0]?.settings, {
        ...alerts.settings,
        mustAcknowledge: false,
        notify: "never",
        raiseBell: false,
        postsPerHour: 1,
      });
      assert.strictEqual(
        (yield* service.raise(raiseInput(agent("legacy"), "Another sender")).pipe(Effect.flip))
          ._tag,
        "NotificationRateLimitedError",
      );
    }).pipe(Effect.provide(testLayer)),
);

it.effect("stores owner guidance separately from reports and orders it by channel activity", () =>
  Effect.gen(function* () {
    const service = yield* Service.NotificationService;
    const author = { kind: "user", id: "owner" } as const;
    const settings = {
      unreadDot: "list-only",
      notify: "never",
      historyDays: 90,
      raiseBell: false,
      mustAcknowledge: false,
    } as const;
    yield* service.dispatchChannel(
      {
        type: "channel.create",
        name: "First",
        settings: { ...settings, guidance: "Finished first reports." },
      },
      author,
    );
    yield* service.dispatchChannel(
      {
        type: "channel.create",
        name: "Second",
        settings: { ...settings, guidance: "Finished second reports." },
      },
      author,
    );
    yield* service.postChannel({ name: "First", title: "Older" }, author);
    yield* TestClock.adjust("1 second");
    const second = yield* service.postChannel({ name: "Second", title: "Recent" }, author);
    yield* service.postChannel({ name: "Auto", title: "Other" }, author);
    assert.deepStrictEqual(yield* service.channelGuidance(ThreadId.make("thread:reader")), [
      { slug: "second", guidance: "Finished second reports." },
      { slug: "first", guidance: "Finished first reports." },
    ]);
    yield* service.dispatchChannel(
      { type: "channel.set-settings", channelId: second.channelId, settings },
      author,
    );
    assert.deepStrictEqual(yield* service.channelGuidance(ThreadId.make("thread:reader")), [
      { slug: "first", guidance: "Finished first reports." },
    ]);
  }).pipe(Effect.provide(testLayer)),
);

const eventSettings = {
  unreadDot: "list-only",
  notify: "never",
  historyDays: 90,
  raiseBell: false,
  mustAcknowledge: false,
} as const;
const initiativeId = GroupId.make("6f1f3c1e-6c55-4f4e-9d0e-0d6f2c1b9a11");
const goalId = GroupId.make("0b6c3e9e-7f5e-4f0e-8d4c-2a9b3e1f6d22");
const goalFinished = (thread: string, title = "Benchmark baseline recorded") => ({
  kind: "goal-finished" as const,
  subject: `${thread} lead`,
  title,
  threadId: ThreadId.make(thread),
  groupId: goalId,
  projectId: ProjectId.make("project-1"),
  groupIds: [goalId, initiativeId],
});

it.effect("mutes a channel for a time, and brings back what showed before", () =>
  Effect.gen(function* () {
    const service = yield* Service.NotificationService;
    const owner = { kind: "user", id: "owner" } as const;
    const tracker = { kind: "agent", id: "tracker" } as const;
    const made = yield* service.postChannel({ name: "Reports", title: "First" }, tracker);
    const { channelId } = made;
    const channel = service
      .listChannels()
      .pipe(Effect.map((channels) => channels.find(({ id }) => id === channelId)!));
    const shows = channel.pipe(
      Effect.map(({ settings, mutedUntil }) => [settings.unreadDot, mutedUntil]),
    );
    const mute = (forMinutes: number | "forever" | null) =>
      service.dispatchChannel({ type: "channel.mute", channelId, forMinutes }, owner);
    const save = (unreadDot: "bell-and-list" | "list-only" | "muted", keepUnreadDot = false) =>
      channel.pipe(
        Effect.flatMap(({ settings }) =>
          service.dispatchChannel(
            {
              type: "channel.set-settings",
              channelId,
              settings: { ...settings, unreadDot },
              keepUnreadDot,
            },
            owner,
          ),
        ),
      );
    yield* save("list-only");
    const lists = yield* Queue.unbounded<ReadonlyArray<Channel>>();
    yield* Stream.runForEach(service.subscribeChannels(), (channels) =>
      Queue.offer(lists, channels),
    ).pipe(Effect.forkScoped({ startImmediately: true }));
    yield* Queue.take(lists);

    const hour = DateTime.formatIso(DateTime.add(yield* DateTime.now, { hours: 1 }));
    yield* mute(60);
    assert.deepStrictEqual(yield* shows, ["muted", hour]);
    yield* Queue.take(lists);
    // An older app saves the settings it was shown, and must not lose what comes back.
    yield* save("muted");
    yield* Queue.take(lists);
    yield* service.postChannel({ name: "Reports", title: "Quiet" }, tracker);
    yield* Queue.take(lists);
    yield* TestClock.adjust("59 minutes");
    assert.deepStrictEqual(yield* shows, ["muted", hour]);
    yield* TestClock.adjust("1 minute");
    const ended = (yield* Queue.take(lists)).find(({ id }) => id === channelId)!;
    assert.deepStrictEqual(
      [ended.settings.unreadDot, ended.mutedUntil, ended.unreadCount],
      ["list-only", undefined, 2],
    );

    yield* mute("forever");
    yield* TestClock.adjust("400 days");
    assert.deepStrictEqual(yield* shows, ["muted", "forever"]);
    yield* mute(null);
    assert.deepStrictEqual(yield* shows, ["list-only", undefined]);
    // A form that left "Unread dot" alone may have seen it before another device changed it.
    yield* save("muted", true);
    assert.deepStrictEqual(yield* shows, ["list-only", undefined]);
    yield* mute(60);
    const { mutedUntil } = yield* channel;
    yield* save("list-only", true);
    assert.deepStrictEqual(yield* shows, ["muted", mutedUntil]);
    yield* mute(null);
    // Muted in the settings, it can be unmuted the same way; another choice there ends the mute.
    yield* save("muted");
    assert.deepStrictEqual(yield* shows, ["muted", "forever"]);
    yield* mute(null);
    assert.deepStrictEqual(yield* shows, ["list-only", undefined]);
    yield* mute("forever");
    yield* save("bell-and-list");
    assert.deepStrictEqual(yield* shows, ["bell-and-list", undefined]);

    // One muted before there was an end only knows that it was muted.
    const sql = yield* SqlClient.SqlClient;
    yield* sql`UPDATE channels SET unread_dot = 'muted' WHERE id = ${channelId}`;
    assert.deepStrictEqual(yield* shows, ["muted", undefined]);
    yield* mute(null);
    assert.deepStrictEqual(yield* shows, ["bell-and-list", undefined]);
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.effect("keeps one notification choice behind a mute, and follows older apps", () =>
  Effect.gen(function* () {
    const service = yield* Service.NotificationService;
    const sql = yield* SqlClient.SqlClient;
    const owner = { kind: "user", id: "owner" } as const;
    const tracker = { kind: "agent", id: "tracker" } as const;
    const { channelId } = yield* service.postChannel(
      { name: "Reports", title: "Fine", outcome: "ok" },
      tracker,
    );
    yield* service.postChannel({ name: "Reports", title: "Late", outcome: "warn" }, tracker);
    const last = yield* service.postChannel(
      { name: "Reports", title: "Broken", outcome: "fail" },
      tracker,
    );
    const channel = service
      .listChannels()
      .pipe(Effect.map((channels) => channels.find(({ id }) => id === channelId)!));
    const mute = (forMinutes: "forever" | null) =>
      service.dispatchChannel({ type: "channel.mute", channelId, forMinutes }, owner);
    const save = (settings: Channel["settings"]) =>
      service.dispatchChannel({ type: "channel.set-settings", channelId, settings }, owner);
    const choice = channel.pipe(
      Effect.map(({ settings }) => [settings.unreadDot, settings.dotWhenUnmuted, settings.notify]),
    );

    assert.strictEqual((yield* channel).newIssueCount, 2);
    yield* service.dispatchChannel(
      { type: "channel.mark-seen", channelId, posts: [{ postId: last.id }] },
      owner,
    );
    assert.strictEqual((yield* channel).newIssueCount, 1);

    yield* mute("forever");
    yield* save(withNotifyChoice((yield* channel).settings, { about: "me", popUps: false }));
    assert.deepStrictEqual(yield* choice, ["muted", "list-only", "never"]);
    yield* mute(null);
    assert.deepStrictEqual(yield* choice, ["list-only", "list-only", "never"]);

    // An older app knows the two settings alone.
    const { dotWhenUnmuted: _unknown, ...shown } = (yield* channel).settings;
    yield* save({ ...shown, unreadDot: "bell-and-list" });
    assert.deepStrictEqual(yield* choice, ["bell-and-list", "bell-and-list", "never"]);

    // A choice made while another device mutes leaves the mute.
    const opened = (yield* channel).settings;
    yield* mute("forever");
    const { settings, keepUnreadDot } = savedNotifySettings(
      opened,
      withNotifyChoice(opened, { about: "me", popUps: true }),
      opened,
    );
    yield* service.dispatchChannel(
      { type: "channel.set-settings", channelId, settings, keepUnreadDot },
      owner,
    );
    assert.deepStrictEqual(yield* choice, ["muted", "list-only", "failures-and-warnings"]);

    // Another setting saved on a device that has not heard of that choice or the mute leaves both.
    const stale = savedNotifySettings(opened, { ...opened, historyDays: 7 }, opened);
    yield* service.dispatchChannel({ type: "channel.set-settings", channelId, ...stale }, owner);
    assert.deepStrictEqual(yield* choice, ["muted", "list-only", "failures-and-warnings"]);
    assert.strictEqual((yield* channel).settings.historyDays, 7);

    // One muted before there was an end stays muted when it gets a choice.
    yield* sql`UPDATE channels SET unread_dot = 'muted' WHERE id = ${channelId}`;
    yield* save(withNotifyChoice((yield* channel).settings, { about: "me", popUps: false }));
    assert.deepStrictEqual(yield* choice, ["muted", "list-only", "never"]);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("says until when Alerts was muted, so what came in then does not pop up", () =>
  Effect.gen(function* () {
    const service = yield* Service.NotificationService;
    const owner = { kind: "user", id: "owner" } as const;
    yield* service.raise(raiseInput(agent("t1"), "Before"));
    const [alerts] = yield* service.listChannels();
    if (!alerts) return yield* Effect.die("Expected Alerts");
    const mute = (forMinutes: number | null) =>
      service.dispatchChannel({ type: "channel.mute", channelId: alerts.id, forMinutes }, owner);
    const events = yield* subscribe;
    assert.notProperty(yield* Queue.take(events), "quietThrough");
    const end = DateTime.formatIso(DateTime.add(yield* DateTime.now, { hours: 1 }));
    yield* mute(60);
    yield* Queue.take(events);
    yield* TestClock.adjust("30 minutes");
    yield* service.raise(raiseInput(agent("t1"), "During"));
    yield* TestClock.adjust("30 minutes");
    let shown = yield* Queue.take(events);
    // The bell's counts may be sent again in between.
    while (shown.type !== "snapshot") shown = yield* Queue.take(events);
    assert.deepInclude(shown, { unreadCount: 2, quietThrough: end });
    // An app that was away meanwhile is told as well.
    assert.deepInclude(yield* Queue.take(yield* subscribe), { quietThrough: end });

    yield* mute(60);
    yield* TestClock.adjust("10 minutes");
    const now = DateTime.formatIso(yield* DateTime.now);
    yield* mute(null);
    assert.deepInclude(yield* Queue.take(yield* subscribe), { quietThrough: now });
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.effect("creates Progress once on the first finished goal and posts it about the thread", () =>
  Effect.gen(function* () {
    const service = yield* Service.NotificationService;
    const owner = { kind: "user", id: "owner" } as const;
    yield* service.postEvent({ ...goalFinished("t1"), kind: "initiative-done" });
    assert.isUndefined((yield* service.listChannels()).find((item) => item.slug === "progress"));

    yield* service.postEvent(goalFinished("t1"));
    const progress = (yield* service.listChannels()).find((item) => item.slug === "progress")!;
    assert.deepInclude(progress, { name: "Progress", unreadCount: 1 });
    assert.deepStrictEqual(progress.settings, {
      ...eventSettings,
      unreadDot: "bell-and-list",
      dotWhenUnmuted: "bell-and-list",
      postsPerHour: 100,
      subscriptions: [{ event: "goal-finished" }],
      banner: { size: "off", color: "neutral", priority: "normal" },
    });
    const [post] = (yield* service.pageChannel({ channelId: progress.id })).posts;
    assert.deepInclude(post, {
      title: "Benchmark baseline recorded",
      outcome: "ok",
      author: { kind: "system", id: "weave" },
      event: { kind: "goal-finished", subject: "t1 lead", threadId: "t1", groupId: goalId },
    });

    yield* service.dispatchChannel({ type: "channel.delete", channelId: progress.id }, owner);
    yield* service.postEvent(goalFinished("t1"));
    assert.isUndefined((yield* service.listChannels()).find((item) => item.slug === "progress"));
  }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "posts events only to channels whose subscription matches its project or initiative",
  () =>
    Effect.gen(function* () {
      const service = yield* Service.NotificationService;
      const owner = { kind: "user", id: "owner" } as const;
      const create = (name: string, subscriptions: ReadonlyArray<ChannelSubscription>) =>
        service.dispatchChannel(
          { type: "channel.create", name, settings: { ...eventSettings, subscriptions } },
          owner,
        );
      yield* create("Initiative", [
        { event: "goal-finished", from: { kind: "initiative", groupId: initiativeId } },
      ]);
      yield* create("Other project", [
        { event: "goal-finished", from: { kind: "project", projectId: ProjectId.make("other") } },
      ]);
      yield* create("Initiatives", [{ event: "initiative-done" }]);
      yield* service.postEvent(goalFinished("t1"));
      const unread = Object.fromEntries(
        (yield* service.listChannels()).map((item) => [item.slug, item.unreadCount]),
      );
      assert.deepInclude(unread, {
        initiative: 1,
        "other-project": 0,
        initiatives: 0,
        progress: 1,
      });
    }).pipe(Effect.provide(testLayer)),
);

it.effect("caps event posts about one thread per hour without limiting other threads", () =>
  Effect.gen(function* () {
    const service = yield* Service.NotificationService;
    for (let index = 0; index < Service.THREAD_EVENT_POSTS_PER_HOUR + 2; index++) {
      yield* service.postEvent(goalFinished("busy", `Goal ${index}`));
    }
    yield* service.postEvent(goalFinished("quiet"));
    const progress = (yield* service.listChannels()).find((item) => item.slug === "progress")!;
    assert.strictEqual(progress.unreadCount, Service.THREAD_EVENT_POSTS_PER_HOUR + 1);
    yield* TestClock.adjust("1 hour");
    yield* service.postEvent(goalFinished("busy", "Next hour"));
    assert.strictEqual(
      (yield* service.listChannels()).find((item) => item.slug === "progress")!.unreadCount,
      Service.THREAD_EVENT_POSTS_PER_HOUR + 2,
    );
  }).pipe(Effect.provide(testLayer)),
);

it.effect("narrows a channel's pages to posts by or about one thread", () =>
  Effect.gen(function* () {
    const service = yield* Service.NotificationService;
    yield* service.postEvent(goalFinished("t1", "About t1"));
    yield* service.postEvent(goalFinished("t2", "About t2"));
    yield* service.postChannel({ name: "Progress", title: "By t1" }, { kind: "agent", id: "t1" });
    yield* service.postChannel({ name: "Progress", title: "By owner" }, { kind: "user", id: "t1" });
    const progress = (yield* service.listChannels()).find((item) => item.slug === "progress")!;
    const titles = (threadId?: string) =>
      service
        .pageChannel({ channelId: progress.id, ...(threadId === undefined ? {} : { threadId }) })
        .pipe(Effect.map((page) => page.posts.map((post) => post.title)));
    assert.deepStrictEqual(yield* titles("t1"), ["By t1", "About t1"]);
    assert.deepStrictEqual(yield* titles(), ["By owner", "By t1", "About t2", "About t1"]);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("keeps subscriptions when settings omit them and refuses them on Alerts", () =>
  Effect.gen(function* () {
    const service = yield* Service.NotificationService;
    const owner = { kind: "user", id: "owner" } as const;
    yield* service.postEvent(goalFinished("t1"));
    const channels = yield* service.listChannels();
    const progress = channels.find((item) => item.slug === "progress")!;
    const alerts = channels.find((item) => item.slug === "alerts")!;
    yield* service.dispatchChannel(
      { type: "channel.set-settings", channelId: progress.id, settings: eventSettings },
      owner,
    );
    const subscriptions = () =>
      service
        .listChannels()
        .pipe(
          Effect.map(
            (list) => list.find((item) => item.slug === "progress")!.settings.subscriptions,
          ),
        );
    assert.deepStrictEqual(yield* subscriptions(), [{ event: "goal-finished" }]);
    yield* service.dispatchChannel(
      {
        type: "channel.set-settings",
        channelId: progress.id,
        settings: { ...eventSettings, subscriptions: [] },
      },
      owner,
    );
    assert.isUndefined(yield* subscriptions());
    const refused = yield* service
      .dispatchChannel(
        {
          type: "channel.set-settings",
          channelId: alerts.id,
          settings: { ...alerts.settings, subscriptions: [{ event: "goal-finished" }] },
        },
        owner,
      )
      .pipe(Effect.flip);
    assert.strictEqual(refused.reason, "invalid-input");
  }).pipe(Effect.provide(testLayer)),
);

it.effect("narrows a page to one thread past a post whose source does not parse", () =>
  Effect.gen(function* () {
    const service = yield* Service.NotificationService;
    const sql = yield* SqlClient.SqlClient;
    yield* service.postEvent(goalFinished("t1", "About t1"));
    const broken = yield* service.postChannel(
      { name: "Progress", title: "Broken source" },
      { kind: "user", id: "owner" },
    );
    yield* sql`UPDATE notifications SET source_json = '{not json'
      WHERE channel_id = ${broken.channelId} AND channel_sequence = ${broken.id}`;
    const page = yield* service.pageChannel({ channelId: broken.channelId, threadId: "t1" });
    assert.deepStrictEqual(
      page.posts.map((post) => post.title),
      ["About t1"],
    );
  }).pipe(Effect.provide(testLayer)),
);

it.effect("skips an event post to a channel whose acknowledgment backlog is full", () =>
  Effect.gen(function* () {
    const service = yield* Service.NotificationService;
    const sql = yield* SqlClient.SqlClient;
    yield* service.dispatchChannel(
      {
        type: "channel.create",
        name: "Watch",
        settings: {
          ...eventSettings,
          mustAcknowledge: true,
          subscriptions: [{ event: "goal-finished" }],
        },
      },
      { kind: "user", id: "owner" },
    );
    const watch = (yield* service.listChannels()).find((item) => item.slug === "watch")!;
    yield* sql`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1000)
      INSERT INTO notifications (id, created_at, updated_at, severity, title, source_json, dedupe_key, channel_id)
      SELECT 'backlog:' || i, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', 'info',
        'Pending ' || i, '{"kind":"report","authorKind":"system","authorId":"fixture"}', 'backlog:' || i, ${watch.id}
      FROM n`;
    yield* service.postEvent(goalFinished("t1"));
    const counts = Object.fromEntries(
      (yield* service.listChannels()).map((item) => [item.slug, item.unacknowledgedCount]),
    );
    assert.strictEqual(counts.watch, 1000);
    assert.strictEqual(
      (yield* service.listChannels()).find((item) => item.slug === "progress")?.unreadCount,
      1,
    );
  }).pipe(Effect.provide(testLayer)),
);

it.effect("announces a new Progress channel even when its first post is held back", () =>
  Effect.gen(function* () {
    const service = yield* Service.NotificationService;
    yield* service.dispatchChannel(
      {
        type: "channel.create",
        name: "Milestones",
        settings: { ...eventSettings, subscriptions: [{ event: "initiative-done" }] },
      },
      { kind: "user", id: "owner" },
    );
    for (let index = 0; index < Service.THREAD_EVENT_POSTS_PER_HOUR; index++) {
      yield* service.postEvent({ ...goalFinished("t1"), kind: "initiative-done" });
    }
    const lists = yield* Queue.unbounded<ChannelList>();
    yield* Stream.runForEach(service.subscribeChannels(), (list) => Queue.offer(lists, list)).pipe(
      Effect.forkScoped,
    );
    assert.isUndefined((yield* Queue.take(lists)).find((item) => item.slug === "progress"));
    yield* service.postEvent(goalFinished("t1"));
    const announced = (yield* Queue.take(lists)).find((item) => item.slug === "progress");
    assert.deepInclude(announced, { name: "Progress", unreadCount: 0 });
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.effect("creates Progress on a later goal when the channel list was full at the first", () =>
  Effect.gen(function* () {
    const service = yield* Service.NotificationService;
    const owner = { kind: "user", id: "owner" } as const;
    for (let index = 0; index < 99; index++) {
      yield* service.dispatchChannel({ type: "channel.create", name: `Fixture ${index}` }, owner);
    }
    yield* service.postEvent(goalFinished("t1"));
    assert.isUndefined((yield* service.listChannels()).find((item) => item.slug === "progress"));
    const spare = (yield* service.listChannels()).find((item) => item.slug === "fixture-0")!;
    yield* service.dispatchChannel({ type: "channel.delete", channelId: spare.id }, owner);
    yield* service.postEvent(goalFinished("t2"));
    assert.deepInclude(
      (yield* service.listChannels()).find((item) => item.slug === "progress"),
      { name: "Progress", unreadCount: 1 },
    );
  }).pipe(Effect.provide(testLayer)),
);

it.effect("holds event posts to each subscribed channel's own hourly limit", () =>
  Effect.gen(function* () {
    const service = yield* Service.NotificationService;
    yield* service.dispatchChannel(
      {
        type: "channel.create",
        name: "Slow",
        settings: {
          ...eventSettings,
          postsPerHour: 2,
          subscriptions: [{ event: "goal-finished" }],
        },
      },
      { kind: "user", id: "owner" },
    );
    for (const thread of ["t1", "t2", "t3"]) yield* service.postEvent(goalFinished(thread));
    const unread = Object.fromEntries(
      (yield* service.listChannels()).map((item) => [item.slug, item.unreadCount]),
    );
    assert.deepInclude(unread, { slow: 2, progress: 3 });
  }).pipe(Effect.provide(testLayer)),
);

it.effect("refuses an answer to a post that has expired, before the next post removes it", () =>
  Effect.gen(function* () {
    const service = yield* Service.NotificationService;
    const owner = { kind: "user", id: "local-user" } as const;
    const { channelId, id: postId } = yield* service.postChannel(
      { name: "Reports", title: "Old report" },
      owner,
    );
    const answer = service.dispatchChannel(
      { type: "channel.post-action", channelId, postId, action: { type: "reply", body: "Late" } },
      owner,
    );
    yield* answer;
    yield* TestClock.adjust("91 days");
    assert.deepStrictEqual((yield* service.pageChannel({ channelId })).posts, []);
    assert.strictEqual((yield* Effect.flip(answer)).reason, "post-not-found");
  }).pipe(Effect.provide(testLayer)),
);

it.effect("only a person's words let a paused listening thread go on", () =>
  Effect.gen(function* () {
    const service = yield* Service.NotificationService;
    const owner = { kind: "user", id: "local-user" } as const;
    const agent = { kind: "agent", id: "thread-1" } as const;
    const post = yield* service.postChannel({ name: "Reports", title: "First" }, agent);
    const { channelId, id: postId } = post;
    const sql = yield* SqlClient.SqlClient;
    const pause = sql`INSERT INTO channel_listeners (channel_id, thread_id, messages)
      VALUES (${channelId}, 'thread-2', 10) ON CONFLICT DO UPDATE SET messages = 10`;
    const paused = service
      .listChannels()
      .pipe(
        Effect.map((all) =>
          all.some(({ id, listenerPausedAfter }) => id === channelId && listenerPausedAfter === 10),
        ),
      );
    const answer = (author: typeof owner | typeof agent) =>
      service.dispatchChannel(
        {
          type: "channel.post-action",
          channelId,
          postId,
          action: { type: "reply", body: "On it" },
        },
        author,
      );
    yield* pause;
    yield* answer(agent);
    yield* service.postChannel({ name: "Reports", title: "Second" }, agent);
    assert.isTrue(yield* paused);
    yield* answer(owner);
    assert.isFalse(yield* paused);
    yield* pause;
    assert.isTrue(yield* paused);
    yield* service.postChannel({ name: "Reports", title: "Third" }, owner);
    assert.isFalse(yield* paused);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("keeps answers under their post and tells subscribers about each", () =>
  Effect.gen(function* () {
    const service = yield* Service.NotificationService;
    const sql = yield* SqlClient.SqlClient;
    const owner = { kind: "user", id: "local-user" } as const;
    const first = yield* service.postChannel({ name: "Reports", title: "First" }, owner);
    const second = yield* service.postChannel({ name: "Reports", title: "Second" }, owner);
    const { channelId } = first;
    const revision = service
      .listChannels()
      .pipe(
        Effect.map((channels) => channels.find(({ id }) => id === channelId)?.postsRevision ?? 0),
      );
    const before = yield* revision;
    for (const body of ["Which file?", "The second one."]) {
      yield* service.dispatchChannel(
        {
          type: "channel.post-action",
          channelId,
          postId: first.id,
          action: { type: "reply", body },
        },
        owner,
      );
    }
    assert.isAbove(yield* revision, before);
    // An answer that no longer decodes is skipped and leaves the rest of the page readable.
    yield* sql`INSERT INTO channel_replies (notification_id, source_json, body, created_at)
      SELECT notification_id, '{}', 'Unreadable', created_at FROM channel_replies LIMIT 1`;
    yield* sql`UPDATE notifications SET page_json = '{' WHERE title = 'Second'`;
    const { posts } = yield* service.pageChannel({ channelId });
    assert.notProperty(posts[0], "page");
    assert.deepStrictEqual(
      posts.map(({ title, replies }) => [
        title,
        replies?.map(({ author, body }) => [author, body]),
      ]),
      [
        ["Second", undefined],
        [
          "First",
          [
            [owner, "Which file?"],
            [owner, "The second one."],
          ],
        ],
      ],
    );
    yield* service.dispatchChannel(
      { type: "channel.post-action", channelId, postId: first.id, action: { type: "delete" } },
      owner,
    );
    assert.deepStrictEqual(yield* sql`SELECT id FROM channel_replies`, []);
    assert.strictEqual((yield* service.pageChannel({ channelId })).posts[0]?.id, second.id);
  }).pipe(Effect.provide(testLayer)),
);

const newAnswersFeed = Effect.gen(function* () {
  const service = yield* Service.NotificationService;
  const owner = { kind: "user", id: "local-user" } as const;
  const tracker = { kind: "agent", id: "thread-1" } as const;
  type Author = typeof owner | typeof tracker;
  const asked = yield* service.postChannel({ name: "Budget", title: "Food?" }, owner);
  const { channelId } = asked;
  const posts = service.pageChannel({ channelId }).pipe(Effect.map((page) => page.posts));
  return {
    asked,
    channelId,
    owner,
    tracker,
    service,
    /** Answers and gives back the answer's id. */
    answer: (postId: number, author: Author, body = "187.70") =>
      service
        .dispatchChannel(
          {
            type: "channel.post-action",
            channelId,
            postId,
            action: { type: "reply", body },
          },
          author,
        )
        .pipe(
          Effect.andThen(posts),
          Effect.map((all) => all.find(({ id }) => id === postId)!.replies!.at(-1)!.id),
        ),
    see: (postId: number, answerId: number) =>
      service.dispatchChannel(
        { type: "channel.mark-answers-read", channelId, postId, answerId },
        owner,
      ),
    channel: service
      .listChannels()
      .pipe(Effect.map((all) => all.find(({ id }) => id === channelId)!)),
    /** Each post's first new answer, by post. */
    fresh: posts.pipe(
      Effect.map((all) =>
        Object.fromEntries(
          all.flatMap(({ id, newAnswersFrom }) =>
            newAnswersFrom === undefined ? [] : [[id, newAnswersFrom]],
          ),
        ),
      ),
    ),
  };
});

it.effect("counts an answer as new only when it is for the user", () =>
  Effect.gen(function* () {
    const { answer, asked, channel, channelId, fresh, owner, service, tracker } =
      yield* newAnswersFeed;
    const report = yield* service.postChannel({ name: "Budget", title: "Report" }, tracker);
    // Agents talk under an agent's report, and the user answers their own question.
    yield* answer(report.id, tracker);
    yield* answer(asked.id, owner);
    assert.notProperty(yield* channel, "unreadAnswers");
    assert.deepEqual(yield* fresh, {});

    // From the user's first answer on, that report is the user's conversation too.
    yield* answer(report.id, owner);
    assert.notProperty(yield* channel, "unreadAnswers");
    const later = yield* answer(report.id, tracker);
    const first = yield* answer(asked.id, tracker);
    const last = yield* answer(asked.id, tracker);
    assert.deepEqual((yield* channel).unreadAnswers, {
      count: 3,
      postId: asked.id,
      answerId: last,
    });
    assert.deepEqual(yield* fresh, { [asked.id]: first, [report.id]: later });

    // They are news beside the posts, which older apps keep counting as before.
    assert.strictEqual((yield* channel).unreadCount, 2);
    const { settings } = yield* channel;
    assert.strictEqual(settings.unreadDot, "bell-and-list");
    yield* service.dispatchChannel(
      {
        type: "channel.set-settings",
        channelId,
        settings: { ...settings, unreadDot: "muted" },
      },
      owner,
    );
    assert.notProperty(yield* channel, "unreadAnswers");
  }).pipe(Effect.provide(testLayer)),
);

it.effect("stops counting an answer once seen, under its post only and never backwards", () =>
  Effect.gen(function* () {
    const { answer, asked, channel, fresh, owner, see, service } = yield* newAnswersFeed;
    const tracker = { kind: "agent", id: "thread-1" } as const;
    const other = yield* service.postChannel({ name: "Budget", title: "Rent?" }, owner);
    const older = yield* answer(other.id, tracker);
    const first = yield* answer(asked.id, tracker);
    const second = yield* answer(asked.id, tracker);

    const unseenRevision = (yield* channel).postsRevision ?? 0;
    yield* see(asked.id, second);
    // One step makes each app read the page once.
    assert.strictEqual((yield* channel).postsRevision, unseenRevision + 1);
    assert.deepEqual((yield* channel).unreadAnswers, {
      count: 1,
      postId: other.id,
      answerId: older,
    });
    const { postsRevision, readThroughPostId } = yield* channel;
    // The other device reports late what it saw first.
    yield* see(asked.id, first);
    assert.deepEqual(yield* fresh, { [other.id]: older });
    assert.strictEqual((yield* channel).postsRevision, postsRevision);
    assert.strictEqual(readThroughPostId, null);

    // An answer nobody has written yet cannot be seen in advance.
    yield* see(other.id, older + 1000);
    assert.notProperty(yield* channel, "unreadAnswers");
    assert.isAbove((yield* channel).postsRevision ?? 0, postsRevision ?? 0);
    const next = yield* answer(other.id, tracker);
    assert.deepEqual(yield* fresh, { [other.id]: next });

    yield* service.dispatchChannel(
      {
        type: "channel.post-action",
        channelId: other.channelId,
        postId: other.id,
        action: { type: "delete" },
      },
      owner,
    );
    assert.notProperty(yield* channel, "unreadAnswers");
    assert.strictEqual((yield* Effect.flip(see(other.id, next))).reason, "post-not-found");
  }).pipe(Effect.provide(testLayer)),
);

it.effect("marks a whole channel's answers read, up to the newest one the app knew of", () =>
  Effect.gen(function* () {
    const { answer, asked, channel, channelId, fresh, owner, service, tracker } =
      yield* newAnswersFeed;
    const other = yield* service.postChannel({ name: "Budget", title: "Rent?" }, owner);
    const elsewhere = yield* service.postChannel({ name: "Travel", title: "When?" }, owner);
    yield* service.dispatchChannel(
      {
        type: "channel.post-action",
        channelId: elsewhere.channelId,
        postId: elsewhere.id,
        action: { type: "reply", body: "Monday" },
      },
      tracker,
    );
    yield* answer(asked.id, tracker);
    yield* answer(other.id, tracker);
    const known = (yield* channel).unreadAnswers!;
    assert.strictEqual(known.count, 2);
    // It arrives while the user presses the button.
    const justNow = yield* answer(asked.id, tracker);
    yield* service.dispatchChannel(
      { type: "channel.mark-answers-read", channelId, answerId: known.answerId },
      owner,
    );
    assert.deepEqual(yield* fresh, { [asked.id]: justNow });
    assert.deepEqual((yield* channel).unreadAnswers, {
      count: 1,
      postId: asked.id,
      answerId: justNow,
    });
    // Posts keep their own read position, and other channels their answers.
    assert.strictEqual((yield* channel).readThroughPostId, null);
    const channels = yield* service.listChannels();
    assert.strictEqual(
      channels.find(({ id }) => id === elsewhere.channelId)?.unreadAnswers?.count,
      1,
    );
  }).pipe(Effect.provide(testLayer)),
);

it.effect("keeps a Post-to-feeds grant to its feeds and hourly rate and marks its posts", () =>
  Effect.gen(function* () {
    const service = yield* Service.NotificationService;
    const owner = { kind: "user", id: "owner" } as const;
    const sam = { kind: "system", id: "Sam's agents" } as const;
    const grant = { key: "session-sam", channels: ["shared-work"] };
    const created = yield* service.postChannel({ name: "Private", title: "Owner only" }, owner);
    // A name resolves to the channel it matches; the channel it lands in must be allowed.
    yield* service.dispatchChannel(
      { type: "channel.rename", channelId: created.channelId, name: "Shared work" },
      owner,
    );
    const renamed = yield* service
      .postChannel({ name: "Shared work", title: "Into the renamed channel" }, sam, {
        feedGrant: grant,
      })
      .pipe(Effect.flip);
    assert.strictEqual(renamed.reason, "channel-not-allowed");
    assert.include(renamed.message, "shared-work");
    yield* service.dispatchChannel(
      { type: "channel.rename", channelId: created.channelId, name: "Private" },
      owner,
    );

    const refused = yield* service
      .postChannel({ name: "Private", title: "Peek" }, sam, { feedGrant: grant })
      .pipe(Effect.flip);
    assert.strictEqual(refused.reason, "channel-not-allowed");
    assert.strictEqual(
      refused.message,
      "This sign-in may post only to shared-work, not Private. Ask whoever issued its code to add the channel.",
    );
    const notCreated = yield* service
      .postChannel({ name: "Elsewhere", title: "New feed" }, sam, { feedGrant: grant })
      .pipe(Effect.flip);
    assert.strictEqual(notCreated.reason, "channel-not-allowed");
    assert.notInclude(
      (yield* service.listChannels()).map((channel) => channel.slug),
      "elsewhere",
    );

    // An allowed feed that does not exist yet is created by the first post, as for anyone.
    const posted = yield* service.postChannel(
      { name: "Shared Work", title: "Merged the API change", body: "See the PR." },
      sam,
      { feedGrant: grant },
    );
    assert.deepStrictEqual(posted.postedThrough, { kind: "feed-grant", name: "Sam's agents" });
    const page = { attachmentId: "page-html", height: 200 };
    const withPage = yield* service
      .postChannel({ name: "Shared Work", title: "Chart", body: "Chart as text" }, sam, {
        feedGrant: grant,
        page,
      })
      .pipe(Effect.flip);
    assert.strictEqual(withPage.reason, "invalid-input");
    // The channel a grant creates takes its slug as its name, not the poster's wording.
    assert.strictEqual(
      (yield* service.listChannels()).find((channel) => channel.slug === "shared-work")?.name,
      "shared-work",
    );
    // An outside poster's failure never becomes a critical alert.
    const failed = yield* service.postChannel(
      { name: "shared-work", title: "Build broke", outcome: "fail" },
      sam,
      { feedGrant: grant },
    );
    yield* service.postChannel(
      { name: "shared-work", title: "Our build broke", outcome: "fail" },
      owner,
    );
    // Nor does an urgent one; grants never name Alerts, but the service caps it regardless.
    const urgent = yield* service.postChannel(
      { name: "Alerts", title: "Wake the owner", importance: "urgent" },
      sam,
      { feedGrant: { key: "session-alerts", channels: ["alerts"] } },
    );
    const sql = yield* SqlClient.SqlClient;
    const severities = yield* sql<{ title: string; severity: string }>`
      SELECT title, severity FROM notifications
      WHERE (channel_id = ${failed.channelId} AND title IN ('Build broke', 'Our build broke'))
        OR (channel_id = ${urgent.channelId} AND title = 'Wake the owner')`;
    assert.deepStrictEqual(Object.fromEntries(severities.map((row) => [row.title, row.severity])), {
      "Build broke": "warning",
      "Our build broke": "critical",
      "Wake the owner": "warning",
    });
    assert.deepStrictEqual(posted.author, sam);
    const [read] = (yield* service.pageChannelByName("shared-work", { postId: posted.id })).posts;
    assert.deepStrictEqual(read?.postedThrough, { kind: "feed-grant", name: "Sam's agents" });
    const ownPost = yield* service.postChannel({ name: "Shared work", title: "Mine" }, owner);
    assert.isUndefined(ownPost.postedThrough);

    for (let index = 2; index < Service.FEED_GRANT_POSTS_PER_HOUR; index++) {
      yield* service.postChannel({ name: "shared-work", title: `Update ${index}` }, sam, {
        feedGrant: grant,
      });
    }
    const limited = yield* service
      .postChannel({ name: "shared-work", title: "One too many" }, sam, { feedGrant: grant })
      .pipe(Effect.flip);
    assert.strictEqual(limited.reason, "poster-rate-limited");
    assert.include(
      limited.message,
      `${Service.FEED_GRANT_POSTS_PER_HOUR} times an hour. Try again in 60 minutes.`,
    );
    // The limit is the grant's own: another grant and the owner still post.
    yield* service.postChannel({ name: "shared-work", title: "Other friend" }, sam, {
      feedGrant: { ...grant, key: "session-alex" },
    });
    yield* service.postChannel({ name: "shared-work", title: "Owner again" }, owner);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("keeps override alerts pending until explicitly acknowledged", () =>
  Effect.gen(function* () {
    const service = yield* Service.NotificationService;
    const sql = yield* SqlClient.SqlClient;
    const id = NotificationId.make("override-change:test");
    const later = NotificationId.make("override-change:later");
    const now = "2026-12-17T12:00:00.000Z";
    const insert = (id: NotificationId) => sql`INSERT INTO notifications
      (id, created_at, updated_at, severity, title, source_json, dedupe_key)
      VALUES (${id}, ${now}, ${now}, 'warning', 'Agent changed an override',
        '{"kind":"agent","threadId":"issuer"}', ${id})`;
    yield* insert(id);
    assert.strictEqual((yield* service.markAllRead()).count, 0);
    yield* service.update({ ids: [id], action: { type: "read" } });
    yield* service.update({ ids: [id], action: { type: "dismiss" } });

    const events = yield* subscribe;
    const pending = yield* Queue.take(events);
    assert.strictEqual(pending.unreadCount, 1);
    assert.strictEqual(pending.items[0]?.dismissedAt, null);
    assert.deepStrictEqual((yield* service.pageChannelByName("Alerts", {})).posts, []);
    const [alerts] = yield* service.listChannels();
    assert.strictEqual(alerts?.pendingOverrideCount, 1);

    yield* service.update({ ids: [id], action: { type: "acknowledge" } });
    assert.strictEqual((yield* Queue.take(events)).unreadCount, 0);

    const secondEvents = yield* subscribe;
    assert.strictEqual((yield* Queue.take(secondEvents)).unreadCount, 0);
    const inserted = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const commit = yield* service
      .commitOverrideWrite(
        sql.withTransaction(
          insert(later).pipe(
            Effect.andThen(Deferred.succeed(inserted, undefined)),
            Effect.andThen(Deferred.await(release)),
          ),
        ),
        () => later,
      )
      .pipe(Effect.forkScoped);
    yield* Deferred.await(inserted);
    const joiningEvents = yield* subscribe;
    yield* Deferred.succeed(release, undefined);
    yield* Fiber.join(commit);
    const joined = yield* Queue.take(joiningEvents);
    assert.deepInclude(joined, { type: "snapshot", unreadCount: 1 });
    assert.deepStrictEqual(
      joined.items.map((item) => item.id),
      [later],
    );
    const raised = yield* Queue.take(events);
    assert.deepInclude(raised, { type: "upsert", unreadCount: 1 });
    assert.deepStrictEqual(
      raised.items.map((item) => item.id),
      [later],
    );
    assert.deepStrictEqual(yield* Queue.take(secondEvents), raised);
    yield* service.dispatchChannel(
      {
        type: "channel.set-settings",
        channelId: alerts!.id,
        settings: {
          unreadDot: "muted",
          notify: "never",
          historyDays: 90,
          raiseBell: false,
          mustAcknowledge: false,
        },
      },
      { kind: "user", id: "owner" },
    );
    const muted = yield* Queue.take(events);
    assert.deepStrictEqual(yield* Queue.take(secondEvents), muted);
    assert.deepStrictEqual(yield* Queue.take(joiningEvents), muted);
    const page = yield* service.pageChannel({ channelId: alerts!.id, notificationId: later });
    const [post] = page.posts;
    assert.strictEqual(post?.alert?.requiresAcknowledgment, true);
    yield* service.dispatchChannel(
      {
        type: "channel.post-action",
        channelId: alerts!.id,
        postId: post!.id,
        action: { type: "acknowledge" },
      },
      { kind: "user", id: "owner" },
    );
    const acknowledged = yield* Queue.take(events);
    assert.deepInclude(acknowledged, { type: "upsert", unreadCount: 0 });
    assert.strictEqual(acknowledged.items[0]?.id, later);
    assert.isNotNull(acknowledged.items[0]?.readAt);
    assert.deepStrictEqual(yield* Queue.take(secondEvents), acknowledged);
    assert.deepStrictEqual(yield* Queue.take(joiningEvents), acknowledged);
    assert.strictEqual(yield* Queue.size(events), 0);
    assert.strictEqual(yield* Queue.size(secondEvents), 0);

    yield* sql`WITH RECURSIVE backlog(n) AS (
      SELECT 1 UNION ALL SELECT n + 1 FROM backlog WHERE n < 201
    )
    INSERT INTO notifications (id, created_at, updated_at, severity, title, source_json, dedupe_key)
    SELECT 'override-change:backlog-' || n, ${now}, ${now}, 'warning', 'Agent changed an override',
      '{"kind":"agent","threadId":"issuer"}', 'override-change:backlog-' || n FROM backlog`;
    const context = yield* Layer.build(Layer.fresh(Service.layer));
    const restarted = Context.get(context, Service.NotificationService);
    const snapshot = yield* Stream.runHead(restarted.subscribe());
    assert.strictEqual(Option.getOrUndefined(snapshot)?.unreadCount, 201);
    assert.lengthOf(Option.getOrUndefined(snapshot)?.items ?? [], 200);
    assert.strictEqual((yield* restarted.markAllRead()).count, 0);
    const older = yield* restarted.pageChannel({
      channelId: alerts!.id,
      notificationId: NotificationId.make("override-change:backlog-1"),
      unacknowledged: true,
    });
    assert.lengthOf(older.posts, 1);
  }).pipe(Effect.provide(testLayer)),
);

const owner = { kind: "user", id: "local-user" } as const;

it.effect("a post goes to the channel it was written in, never to a new one with its name", () =>
  Effect.gen(function* () {
    const service = yield* Service.NotificationService;
    const input = { name: "budget", title: "How much is left?", body: "" };
    const { channelId } = yield* service.postChannel(input, owner);
    // The id decides, also when the channel has another name by now.
    const renamed = yield* service.postChannel({ ...input, name: "household" }, owner, {
      channelId,
    });
    assert.strictEqual(renamed.channelId, channelId);

    yield* service.dispatchChannel({ type: "channel.delete", channelId }, owner);
    const other = yield* service.postChannel(input, owner);
    assert.notStrictEqual(other.channelId, channelId);
    const refused = yield* service.postChannel(input, owner, { channelId }).pipe(Effect.flip);
    assert.strictEqual(refused.reason, "channel-not-found");
    const { posts } = yield* service.pageChannel({ channelId: other.channelId });
    assert.deepStrictEqual(
      posts.map(({ id }) => id),
      [other.id],
    );
  }).pipe(Effect.provide(testLayer)),
);

it.effect("a repeated send of the same request stores one post and one answer", () =>
  Effect.gen(function* () {
    const service = yield* Service.NotificationService;
    const requestId = "5c4f9a3e-6a3b-4a59-9d0e-0f6c1f1b7a01";
    const answerId = "5c4f9a3e-6a3b-4a59-9d0e-0f6c1f1b7a02";
    const input = { name: "budget", title: "How much is left?", body: "" };
    const post = yield* service.postChannel(input, owner, { requestId });
    const { channelId } = post;
    assert.strictEqual((yield* service.postChannel(input, owner, { requestId })).id, post.id);
    const answer = (id: string, { postId = post.id, body = "And rent?" } = {}) =>
      service.dispatchChannel(
        {
          type: "channel.post-action",
          channelId,
          postId,
          action: { type: "reply", body, requestId: id },
        },
        owner,
      );
    yield* answer(answerId);
    yield* answer(answerId);
    const page = yield* service.pageChannel({ channelId });
    assert.strictEqual(page.posts.length, 1);
    assert.strictEqual(page.posts[0]?.replies?.length, 1);

    // An id that stood for something else is refused, so no new words get lost as a repeat.
    const refused = (effect: Effect.Effect<ChannelPost | void, ChannelError>) =>
      effect.pipe(
        Effect.flip,
        Effect.map(({ reason }) => assert.strictEqual(reason, "request-mismatch")),
      );
    const task = { ...input, need: "Pay it today" };
    yield* refused(service.postChannel(task, owner, { requestId }));
    const other = yield* service.postChannel({ ...input, name: "garden" }, owner);
    const second = yield* service.postChannel({ ...input, title: "Rent" }, owner);
    yield* refused(service.postChannel({ ...input, body: "For food" }, owner, { requestId }));
    yield* refused(service.postChannel(input, owner, { channelId: other.channelId, requestId }));
    yield* refused(service.postChannel(input, owner, { requestId: answerId }));
    yield* refused(answer(answerId, { body: "And food?" }));
    yield* refused(answer(answerId, { postId: second.id }));
    yield* refused(answer(requestId));
    const after = yield* service.pageChannel({ channelId });
    assert.deepStrictEqual(
      after.posts.map(({ id, replies }) => [id, replies?.length ?? 0]),
      [
        [second.id, 0],
        [post.id, 1],
      ],
    );

    // A repeat does not bring back a post that was deleted since.
    yield* service.dispatchChannel(
      { type: "channel.post-action", channelId, postId: post.id, action: { type: "delete" } },
      owner,
    );
    const deleted = yield* service.postChannel(input, owner, { requestId }).pipe(Effect.flip);
    assert.strictEqual(deleted.reason, "post-not-found");
    const { posts } = yield* service.pageChannel({ channelId });
    assert.deepStrictEqual(
      posts.map(({ id }) => id),
      [second.id],
    );
  }).pipe(Effect.provide(testLayer)),
);
