import { assert, it } from "@effect/vitest";
import {
  ChannelId,
  type ChannelProfiles,
  channelPostMark,
  markedChannel,
  markSource,
  MessageId,
  ProfileId,
  ThreadId,
  type MessageFollowUpUpdateInput,
  type NotificationStreamEvent,
  type SideChatAnchor,
  type ThreadQuestion,
  ThreadWorkspaceError,
} from "@weave/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { actingFor } from "../profiles/callerHome.ts";
import { ALERTS_ID } from "../profiles/channels.ts";
import { unstatedCallers } from "../profiles/unstatedCallers.ts";
import { NotificationService } from "../notifications/NotificationService.ts";
import * as Notifications from "../notifications/NotificationService.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import { ThreadWorkspace } from "../threadWorkspace/ThreadWorkspace.ts";
import * as Service from "./MessageFollowUpService.ts";

// The inbox outlives one bookmark service, as the database outlives a server restart.
const inboxLayer = Notifications.layer.pipe(
  Layer.provideMerge(Sqlite.layerMemory),
  Layer.provideMerge(SecureRandom.layerWebCrypto),
);
// Questions of t1 that a test has taken away, as a rewind does, or cannot read.
const missing = new Set<string>();
const questionsLayer = Layer.mock(ThreadWorkspace)({
  readSaved: (threadId) =>
    missing.has("unreadable")
      ? Effect.fail(new ThreadWorkspaceError({ code: "storage", message: "Unreadable" }))
      : Effect.succeed({
          brief: null,
          questions: ["Q3", "Q5"]
            .filter((id) => threadId === "t1" && !missing.has(id))
            .map((id) => ({ id }) as ThreadQuestion),
          more: 0,
        }),
  questionGet: ({ threadId, id }) =>
    Effect.succeed(
      threadId === "t1" && (id === "Q3" || id === "Q5")
        ? ({ id, prompt: "Which cache?\nIt matters.", state: "answered" } as ThreadQuestion)
        : undefined,
    ),
});
const serviceLayer = Service.layer.pipe(Layer.provide(questionsLayer));
const testLayer = serviceLayer.pipe(Layer.provideMerge(inboxLayer));

const seed = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const thread = (id: string, title: string, deletedAt: string | null = null) =>
    sql`INSERT INTO orchestration_v2_projection_threads (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, deleted_at, payload_json)
      VALUES (${id}, 'project', ${title}, 'codex', 'full-access', 'default', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', ${deletedAt}, '{}')`;
  const message = (id: string, threadId: string, role: string, text: string) =>
    sql`INSERT INTO orchestration_v2_projection_messages (message_id, thread_id, role, streaming, created_at, updated_at, payload_json)
      VALUES (${id}, ${threadId}, ${role}, 0, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', ${JSON.stringify({ text })})`;
  yield* thread("t1", "Building Weavewing");
  yield* thread("t2", "Lead runbook");
  yield* thread("gone", "Deleted", "2026-01-02T00:00:00.000Z");
  yield* message("m1", "t1", "user", `\n  can we pin chats ${"x".repeat(300)}\nsecond line`);
  yield* message("m2", "t1", "assistant", "Yes.");
  yield* message("m3", "t2", "user", "check the land queue");
  yield* message("m4", "gone", "user", "lost");
  yield* message("s1", "t1", "system", "internal");
  const toolCall = (id: string, status: string, toolName: string, output: unknown) =>
    sql`INSERT INTO orchestration_v2_projection_turn_items (turn_item_id, thread_id, ordinal, type, status, updated_at, payload_json)
      VALUES (${id}, 't1', 0, 'dynamic_tool', ${status}, '2026-01-01T00:00:00.000Z', ${JSON.stringify({ toolName, output })})`;
  const flagged = { flagId: "F1", sentMessage: "Hi Ryan, v2 shipped." };
  yield* toolCall("c1", "completed", "mcp__weave__flag_for_user", flagged);
  yield* toolCall("c2", "inProgress", "mcp__weave__flag_for_user", flagged);
  yield* toolCall("c3", "completed", "mcp__weave__list_read", { items: [] });
});

const update = (
  threadId: string,
  messageId: string,
  action: MessageFollowUpUpdateInput["action"],
  target: {
    readonly bookmarkId?: string;
    readonly note?: string;
    readonly remindAt?: string;
    readonly anchor?: SideChatAnchor;
    readonly todo?: boolean;
  } = {},
) =>
  Effect.gen(function* () {
    const service = yield* Service.MessageFollowUpService;
    return yield* service.update({
      threadId: ThreadId.make(threadId),
      messageId: MessageId.make(messageId),
      action,
      ...target,
    });
  });
const passage = (messageId: string, start: number, text: string): SideChatAnchor => ({
  messageId: MessageId.make(messageId),
  text,
  start,
  end: start + text.length,
  prefix: "",
  suffix: "",
});
const list = (threadId?: string, bookmarks?: true, sources?: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const service = yield* Service.MessageFollowUpService;
    return yield* service.list({
      ...(threadId === undefined ? {} : { threadId: ThreadId.make(threadId) }),
      ...(bookmarks === undefined ? {} : { bookmarks }),
      ...(sources === undefined ? {} : { sources }),
    });
  });

it.effect("flags with a server-side excerpt and walks every reverse state", () =>
  Effect.gen(function* () {
    yield* seed;
    const flagged = yield* update("t1", "m1", "flag");
    assert.strictEqual(flagged?.threadTitle, "Building Weavewing");
    assert.strictEqual(flagged?.excerpt.length, 200);
    assert.isTrue(flagged?.excerpt.startsWith("can we pin chats"));
    assert.isTrue(flagged?.excerpt.endsWith("…"));
    assert.isNull(flagged?.doneAt);

    yield* TestClock.adjust("1 minute");
    const again = yield* update("t1", "m1", "flag");
    assert.strictEqual(again?.flaggedAt, flagged?.flaggedAt);

    const done = yield* update("t1", "m1", "done");
    assert.isNotNull(done?.doneAt);
    assert.deepStrictEqual(yield* list(), []);
    assert.deepStrictEqual(
      (yield* list("t1")).map((item) => item.messageId),
      ["m1"],
    );
    assert.isNull((yield* update("t1", "m1", "reopen"))?.doneAt);
    assert.isNull(yield* update("t1", "m1", "unflag"));
    assert.deepStrictEqual(yield* list("t1"), []);
    assert.isNull(yield* update("t1", "m1", "unflag"));
  }).pipe(Effect.provide(testLayer)),
);

it.effect("names a message's picture, also in a row saved with its address", () =>
  Effect.gen(function* () {
    yield* seed;
    const sql = yield* SqlClient.SqlClient;
    const address = "Paint the door ![blue-door.png](weave-context://v1/image/image_door)";
    yield* sql`UPDATE orchestration_v2_projection_messages
      SET payload_json = ${JSON.stringify({ text: `${address} now` })} WHERE message_id = 'm3'`;
    const flagged = yield* update("t2", "m3", "flag");
    assert.strictEqual(flagged?.excerpt, "Paint the door blue-door.png now");

    const events = yield* inbox;
    yield* sql`UPDATE message_bookmarks SET excerpt = ${`${address.slice(0, -12)}…`}`;
    assert.deepStrictEqual(
      (yield* list("t2")).map((item) => item.excerpt),
      ["Paint the door blue-door.png…"],
    );
    yield* update("t2", "m3", "remind", {
      bookmarkId: flagged!.id!,
      remindAt: yield* inHours(1),
    });
    yield* TestClock.adjust("1 hour");
    const [due] = (yield* Queue.take(events)).items;
    assert.deepStrictEqual(due?.source, {
      kind: "bookmark",
      bookmarkId: flagged!.id!,
      messageId: MessageId.make("m3"),
      excerpt: "Paint the door blue-door.png…",
    });
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.effect("lists open follow-ups across live threads, newest first", () =>
  Effect.gen(function* () {
    yield* seed;
    yield* update("t1", "m1", "flag");
    yield* TestClock.adjust("1 minute");
    yield* update("t2", "m3", "flag");
    yield* update("gone", "m4", "flag");
    assert.deepStrictEqual(
      (yield* list()).map((item) => [item.threadTitle, item.messageId]),
      [
        ["Lead runbook", "m3"],
        ["Building Weavewing", "m1"],
      ],
    );
  }).pipe(Effect.provide(testLayer)),
);

it.effect("refuses messages outside the thread, other authors' messages and unflagged rows", () =>
  Effect.gen(function* () {
    yield* seed;
    for (const [threadId, messageId, action] of [
      ["t2", "m1", "flag"],
      ["t1", "missing", "flag"],
      ["t1", "s1", "flag"],
      // Clients before bookmarks could flag only their own messages.
      ["t1", "m2", "flag"],
      ["t1", "m1", "done"],
      ["t1", "m1", "reopen"],
      // Clients before bookmarks never saw a message shown through a tool call.
      ["t1", "c1", "flag"],
    ] as const) {
      const error = yield* Effect.flip(update(threadId, messageId, action));
      assert.strictEqual(error.code, "not_found");
    }
    const elsewhere = yield* Effect.flip(
      update("t1", "m1", "flag", { anchor: passage("m2", 0, "Yes") }),
    );
    assert.strictEqual(elsewhere.code, "not_found");
    for (const [threadId, messageId] of [
      ["t2", "c1"],
      ["t1", "c2"],
      ["t1", "c3"],
    ] as const)
      assert.strictEqual(
        (yield* Effect.flip(update(threadId, messageId, "flag", { todo: false }))).code,
        "not_found",
      );
  }).pipe(Effect.provide(testLayer)),
);

it.effect("bookmarks whole replies and several passages, each removable on its own", () =>
  Effect.gen(function* () {
    yield* seed;
    const reply = yield* update("t1", "m2", "flag", { todo: false });
    assert.strictEqual(reply?.role, "assistant");
    assert.isUndefined(reply?.anchor);
    assert.strictEqual(reply?.messageCreatedAt, "2026-01-01T00:00:00.000Z");
    // A passage an agent showed through a tool call is saved like its own reply.
    const shown = yield* update("t1", "c1", "flag", { todo: false });
    assert.strictEqual(shown?.role, "assistant");
    assert.strictEqual(shown?.excerpt, "Hi Ryan, v2 shipped.");

    const first = yield* update("t1", "m1", "flag", { anchor: passage("m1", 4, "pin chats") });
    const second = yield* update("t1", "m1", "flag", { anchor: passage("m1", 0, "can") });
    assert.strictEqual(first?.role, "user");
    assert.strictEqual(first?.excerpt, "pin chats");
    assert.deepStrictEqual(first?.anchor, passage("m1", 4, "pin chats"));
    assert.strictEqual(
      (yield* update("t1", "m1", "flag", { anchor: passage("m1", 4, "pin chats") }))?.id,
      first?.id,
    );
    // A passage is not the whole prompt, so the prompt can still be bookmarked by itself.
    const whole = yield* update("t1", "m1", "flag", { todo: true });
    assert.isUndefined(whole?.anchor);
    assert.strictEqual((yield* list("t1", true)).length, 5);

    const done = yield* update("t1", "m1", "done", { bookmarkId: first!.id! });
    assert.strictEqual(done?.id, first?.id);
    assert.isNotNull(done?.doneAt);
    assert.isNull((yield* list("t1", true)).find((item) => item.id === whole?.id)?.doneAt);

    assert.isNull(yield* update("t1", "m1", "unflag", { bookmarkId: first!.id! }));
    assert.deepStrictEqual(
      (yield* list("t1", true)).map((item) => item.id).toSorted(),
      [reply!.id, shown!.id, second!.id, whole!.id].toSorted(),
    );
    const other = yield* Effect.flip(update("t2", "m1", "done", { bookmarkId: second!.id! }));
    assert.strictEqual(other.code, "not_found");
  }).pipe(Effect.provide(testLayer)),
);

it.effect("keeps plain bookmarks out of to-do states until marked as a to-do", () =>
  Effect.gen(function* () {
    yield* seed;
    const plain = yield* update("t1", "m2", "flag", { todo: false });
    assert.isFalse(plain?.todo);
    // Clients before bookmarks send no `todo`, and their follow-ups were to-dos.
    assert.isTrue((yield* update("t2", "m3", "flag"))?.todo);
    const target = { bookmarkId: plain!.id! };
    assert.strictEqual((yield* Effect.flip(update("t1", "m2", "done", target))).code, "not_found");
    assert.deepStrictEqual(
      (yield* list()).map((item) => item.messageId),
      ["m3"],
    );
    assert.deepStrictEqual(
      (yield* list(undefined, true)).map((item) => item.messageId).toSorted(),
      ["m2", "m3"],
    );

    assert.isTrue((yield* update("t1", "m2", "todo", target))?.todo);
    assert.isNotNull((yield* update("t1", "m2", "done", target))?.doneAt);
    const untodo = yield* update("t1", "m2", "untodo", target);
    assert.isFalse(untodo?.todo);
    assert.isNull(untodo?.doneAt);
  }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "shows clients before bookmarks only whole user-message to-dos, and acts on no other",
  () =>
    Effect.gen(function* () {
      yield* seed;
      const followUp = yield* update("t1", "m1", "flag");
      const passageOfIt = yield* update("t1", "m1", "flag", {
        anchor: passage("m1", 4, "pin chats"),
      });
      yield* update("t1", "m2", "flag", { todo: true });
      yield* update("t2", "m3", "flag", { todo: false });
      assert.deepStrictEqual(
        (yield* list("t1")).map((item) => item.id),
        [followUp!.id],
      );
      assert.deepStrictEqual(
        (yield* list()).map((item) => item.id),
        [followUp!.id],
      );

      // Removing the follow-up leaves the passage bookmarked in the same message.
      assert.isNull(yield* update("t1", "m1", "unflag"));
      assert.deepStrictEqual(
        (yield* list("t1", true)).filter((item) => item.messageId === "m1").map((item) => item.id),
        [passageOfIt!.id],
      );
      // A plain bookmark is not a follow-up, so a legacy done cannot reach it.
      assert.strictEqual((yield* Effect.flip(update("t2", "m3", "done"))).code, "not_found");
      assert.isNull(yield* update("t2", "m3", "unflag"));
      assert.strictEqual((yield* list("t2", true)).length, 1);
      // Flagging it the old way makes it a to-do, as a follow-up would be.
      assert.isTrue((yield* update("t2", "m3", "flag"))?.todo);
    }).pipe(Effect.provide(testLayer)),
);

it.effect("creates one bookmark when identical requests race", () =>
  Effect.gen(function* () {
    yield* seed;
    for (const target of [{ todo: false }, { anchor: passage("m1", 4, "pin chats"), todo: true }]) {
      const results = yield* Effect.all(
        Array.from({ length: 6 }, () => update("t1", "m1", "flag", target)),
        { concurrency: "unbounded" },
      );
      assert.strictEqual(new Set(results.map((item) => item?.id)).size, 1);
    }
    assert.strictEqual((yield* list("t1", true)).length, 2);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("keeps different quotes saved at the same offsets apart", () =>
  Effect.gen(function* () {
    yield* seed;
    const first = yield* update("t1", "m1", "flag", { anchor: passage("m1", 4, "pin chats") });
    const moved = yield* update("t1", "m1", "flag", { anchor: passage("m1", 4, "pin rooms") });
    assert.notStrictEqual(first?.id, moved?.id);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("keeps a note on one bookmark until it is cleared", () =>
  Effect.gen(function* () {
    yield* seed;
    const reply = yield* update("t1", "m2", "flag", { todo: false });
    const target = { bookmarkId: reply!.id! };
    assert.strictEqual(
      (yield* update("t1", "m2", "note", { ...target, note: "  why  " }))?.note,
      "why",
    );
    assert.strictEqual((yield* update("t1", "m2", "todo", target))?.note, "why");
    assert.isUndefined((yield* update("t1", "m2", "note", { ...target, note: " " }))?.note);
    const missing = yield* Effect.flip(update("t1", "m1", "note", { note: "x" }));
    assert.strictEqual(missing.code, "not_found");
  }).pipe(Effect.provide(testLayer)),
);

const inHours = (hours: number) =>
  DateTime.now.pipe(Effect.map((now) => DateTime.formatIso(DateTime.add(now, { hours }))));
const inbox = Effect.gen(function* () {
  const notifications = yield* NotificationService;
  const events = yield* Queue.unbounded<NotificationStreamEvent>();
  yield* Stream.runForEach(notifications.subscribe(), (event) => Queue.offer(events, event)).pipe(
    Effect.forkScoped,
  );
  assert.deepStrictEqual((yield* Queue.take(events)).items, []);
  return events;
});

it.effect("sets, reschedules and cancels a reminder on one bookmark only", () =>
  Effect.gen(function* () {
    yield* seed;
    const first = yield* update("t1", "m2", "flag", { anchor: passage("m2", 0, "Yes") });
    const second = yield* update("t1", "m2", "flag", { todo: false });
    const target = { bookmarkId: first!.id! };
    const at = yield* inHours(1);
    assert.strictEqual(
      (yield* update("t1", "m2", "remind", { ...target, remindAt: at }))?.remindAt,
      at,
    );
    const later = yield* inHours(3);
    assert.strictEqual(
      (yield* update("t1", "m2", "remind", { ...target, remindAt: later }))?.remindAt,
      later,
    );
    const listed = yield* list("t1", true);
    assert.strictEqual(listed.find((item) => item.id === first?.id)?.remindAt, later);
    assert.notProperty(
      listed.find((item) => item.id === second?.id),
      "remindAt",
    );
    assert.notProperty(yield* update("t1", "m2", "remind", target), "remindAt");

    const missing = yield* Effect.flip(
      update("t1", "m2", "remind", { bookmarkId: "absent", remindAt: at }),
    );
    assert.strictEqual(missing.code, "not_found");
    const elsewhere = yield* Effect.flip(update("t2", "m2", "remind", { ...target, remindAt: at }));
    assert.strictEqual(elsewhere.code, "not_found");
  }).pipe(Effect.provide(testLayer)),
);

it.effect("rejects an invalid reminder and normalizes a valid offset before scheduling", () =>
  Effect.gen(function* () {
    yield* seed;
    const saved = yield* update("t1", "m1", "flag", { todo: false });
    const target = { bookmarkId: saved!.id! };
    const scheduled = yield* update("t1", "m1", "remind", {
      ...target,
      remindAt: "2026-01-02T03:04:05+02:00",
    });
    assert.strictEqual(scheduled?.remindAt, "2026-01-02T01:04:05.000Z");
    for (const remindAt of ["not a date", "2026-02-30T00:00:00Z"]) {
      const result = yield* Effect.flip(update("t1", "m1", "remind", { ...target, remindAt }));
      assert.strictEqual(result.code, "invalid_reminder");
    }
    assert.strictEqual((yield* list("t1", true))[0]?.remindAt, scheduled?.remindAt);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("raises a generic due reminder even when the thread title comes from the message", () =>
  Effect.gen(function* () {
    yield* seed;
    const events = yield* inbox;
    const saved = yield* update("t1", "m1", "flag", { todo: false });
    const sql = yield* SqlClient.SqlClient;
    yield* sql`UPDATE orchestration_v2_projection_threads SET title = ${saved!.excerpt}
      WHERE thread_id = 't1'`;
    const fence = yield* update("t2", "m3", "flag", { todo: false });
    yield* update("t1", "m1", "remind", { bookmarkId: saved!.id!, remindAt: yield* inHours(1) });
    yield* update("t2", "m3", "remind", { bookmarkId: fence!.id!, remindAt: yield* inHours(2) });

    yield* TestClock.adjust("1 hour");
    const [due] = (yield* Queue.take(events)).items;
    assert.deepStrictEqual(due?.source, {
      kind: "bookmark",
      bookmarkId: saved!.id!,
      messageId: MessageId.make("m1"),
      excerpt: saved!.excerpt,
    });
    assert.strictEqual(due?.threadId, "t1");
    assert.strictEqual(due?.severity, "warning");
    assert.strictEqual(due?.title, "Reminder: saved message");
    assert.isUndefined(due?.body);

    // The next event is the later reminder, so the first was cleared rather than raised again.
    yield* TestClock.adjust("1 hour");
    assert.deepStrictEqual(
      (yield* Queue.take(events)).items.map((item) => item.source),
      [
        {
          kind: "bookmark",
          bookmarkId: fence!.id!,
          messageId: MessageId.make("m3"),
          excerpt: fence!.excerpt,
        },
      ],
    );
    assert.isTrue((yield* list(undefined, true)).every((item) => item.remindAt === undefined));
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.effect("raises neither a removed bookmark's reminder nor one in a deleted thread", () =>
  Effect.gen(function* () {
    yield* seed;
    const sql = yield* SqlClient.SqlClient;
    const events = yield* inbox;
    const removed = yield* update("t1", "m1", "flag", { todo: false });
    const fence = yield* update("t2", "m3", "flag", { todo: false });
    yield* update("t1", "m1", "remind", { bookmarkId: removed!.id!, remindAt: yield* inHours(1) });
    yield* update("t1", "m1", "unflag", { bookmarkId: removed!.id! });
    yield* sql`INSERT INTO message_bookmarks
      (bookmark_id, thread_id, message_id, passage_key, role, excerpt, todo, flagged_at, remind_at)
      VALUES ('in-deleted', 'gone', 'm4', '', 'user', 'lost', 0, '1970-01-01T00:00:00.000Z',
        ${yield* inHours(1)})`;
    yield* update("t2", "m3", "remind", { bookmarkId: fence!.id!, remindAt: yield* inHours(2) });

    yield* TestClock.adjust("2 hours");
    assert.deepStrictEqual(
      (yield* Queue.take(events)).items.map((item) => item.source),
      [
        {
          kind: "bookmark",
          bookmarkId: fence!.id!,
          messageId: MessageId.make("m3"),
          excerpt: fence!.excerpt,
        },
      ],
    );
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.effect("raises a reminder that came due while the server was stopped", () =>
  Effect.gen(function* () {
    yield* seed;
    const saved = yield* Effect.gen(function* () {
      const bookmark = yield* update("t1", "m2", "flag", { todo: false });
      yield* update("t1", "m2", "remind", {
        bookmarkId: bookmark!.id!,
        remindAt: yield* inHours(1),
      });
      return bookmark;
    }).pipe(Effect.provide(serviceLayer));
    yield* TestClock.adjust("2 hours");
    const events = yield* inbox;
    // With a second profile an installed server refuses work that says nobody it is for.
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO profiles VALUES ('work', 'Work', 's', 'c', 0, 1, 'now', 'now'),
      ('personal', 'Personal', 's', 'c', 1, 0, 'now', 'now')`;
    yield* Effect.acquireRelease(
      Effect.sync(() => (unstatedCallers.alwaysFail = false)),
      () => Effect.sync(() => (unstatedCallers.alwaysFail = true)),
    );

    // Restarting builds the service again over the same database.
    yield* Effect.gen(function* () {
      const [due] = (yield* Queue.take(events)).items;
      assert.deepStrictEqual(due?.source, {
        kind: "bookmark",
        bookmarkId: saved!.id!,
        messageId: MessageId.make("m2"),
        excerpt: saved!.excerpt,
      });
    }).pipe(Effect.provide(serviceLayer));
  }).pipe(Effect.scoped, Effect.provide(inboxLayer)),
);

it.effect("lists bookmarks saved before reminders existed without a reminder", () =>
  Effect.gen(function* () {
    yield* seed;
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO message_bookmarks
      (bookmark_id, thread_id, message_id, passage_key, role, excerpt, todo, flagged_at)
      VALUES ('older', 't1', 'm1', '', 'user', 'can we pin chats', 1, '1970-01-01T00:00:00.000Z')`;
    const [older] = yield* list("t1", true);
    assert.strictEqual(older?.id, "older");
    assert.notProperty(older, "remindAt");
  }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "keeps a question by its number among the thread's Marks, whole and only if it exists",
  () =>
    Effect.gen(function* () {
      yield* seed;
      const kept = yield* update("t1", "thread-question:Q3", "flag", { todo: false });
      assert.include(kept, {
        messageId: MessageId.make("thread-question:Q3"),
        excerpt: "Q3 · Which cache?",
        todo: false,
        doneAt: null,
      });
      const target = { bookmarkId: kept!.id! };
      assert.isTrue((yield* update("t1", "thread-question:Q3", "todo", target))?.todo);
      assert.isNotNull((yield* update("t1", "thread-question:Q3", "done", target))?.doneAt);
      assert.equal(
        (yield* update("t1", "thread-question:Q3", "note", { ...target, note: "Ask Ops." }))?.note,
        "Ask Ops.",
      );
      assert.deepEqual(
        (yield* list("t1", true, ["question"])).map((item) => item.messageId),
        [MessageId.make("thread-question:Q3")],
      );
      // A client that names no other sources, as phones before this do, gets only messages.
      yield* update("t1", "m1", "flag", { todo: false });
      for (const sources of [undefined, [], ["channel-post"]])
        assert.deepEqual(
          (yield* list("t1", true, sources)).map((item) => item.messageId),
          [MessageId.make("m1")],
        );
      // A newer client may name a kind this server does not have.
      assert.lengthOf(yield* list("t1", true, ["question", "channel-post"]), 2);
      yield* update("t1", "m1", "unflag", { todo: false });
      // A client from before bookmarks lists only messages.
      assert.deepEqual(yield* list("t1"), []);
      for (const [threadId, source, extra] of [
        ["t1", "thread-question:Q4", {}],
        ["t2", "thread-question:Q3", {}],
        ["t1", "thread-question:Q3", { anchor: passage("thread-question:Q3", 0, "Which") }],
      ] as const) {
        const refused = yield* Effect.flip(
          update(threadId, source, "flag", { todo: true, ...extra }),
        );
        assert.equal(refused.code, "not_found");
      }
      assert.isNull(yield* update("t1", "thread-question:Q3", "unflag", target));
      assert.deepEqual(yield* list("t1", true), []);
    }).pipe(Effect.provide(testLayer)),
);

it.effect("says which kept questions are gone, and lets them be removed", () =>
  Effect.gen(function* () {
    yield* seed;
    const kept = yield* update("t1", "thread-question:Q3", "flag", { todo: false });
    yield* update("t1", "thread-question:Q5", "flag", { todo: true });
    yield* update("t1", "m1", "flag", { todo: false });
    const gone = Effect.gen(function* () {
      const marks = yield* list(undefined, true, ["question"]);
      assert.lengthOf(marks, 3);
      return marks.filter((mark) => mark.sourceGone).map((mark) => mark.messageId);
    });
    assert.deepEqual(yield* gone, []);
    missing.add("Q3");
    assert.deepEqual(yield* gone, [MessageId.make("thread-question:Q3")]);
    // A workspace that cannot be read says nothing about its questions.
    missing.add("unreadable");
    assert.deepEqual(yield* gone, []);
    missing.delete("unreadable");
    yield* update("t1", "thread-question:Q3", "unflag", { bookmarkId: kept!.id! });
    assert.lengthOf(yield* list("t1", true, ["question"]), 2);
  }).pipe(Effect.provide(testLayer), Effect.ensuring(Effect.sync(() => missing.clear()))),
);

const aPost = Effect.gen(function* () {
  const notifications = yield* NotificationService;
  const post = yield* notifications.postChannel(
    { name: "Deploys", title: "The shop is live", body: "All checks passed." },
    { kind: "system", id: "script" },
  );
  const { threadId, messageId } = channelPostMark(post.channelId, post.id);
  return {
    post,
    act: (
      action: MessageFollowUpUpdateInput["action"],
      target: { readonly todo?: boolean; readonly remindAt?: string } = {},
    ) => update(threadId, messageId, action, target),
    shown: notifications
      .pageChannel({ channelId: post.channelId })
      .pipe(Effect.map(({ posts }) => [posts[0]?.mark, posts[0]?.flagged])),
    todos: notifications
      .pageChannel({ channelId: post.channelId, todo: true })
      .pipe(Effect.map(({ posts }) => posts.length)),
  };
});

it("names a channel's post so that nothing takes it for a thread's message", () => {
  const { threadId, messageId } = channelPostMark("c1", 12);
  assert.deepStrictEqual(markSource(messageId), {
    kind: "channel-post",
    channelId: "c1",
    postId: 12,
  });
  assert.strictEqual(markedChannel(threadId), "c1");
  for (const id of ["thread:c1", "mcp:c1", "t1"]) assert.isNull(markedChannel(id));
});

// Each request is what a button of the page sends. See reading.browser.test.tsx.
it.effect("marks a channel's post as saved or to do, one replacing the other", () =>
  Effect.gen(function* () {
    yield* seed;
    const { act, shown, todos } = yield* aPost;
    const saved = yield* act("flag", { todo: false });
    assert.deepInclude(saved, {
      threadTitle: "# Deploys",
      excerpt: "The shop is live",
      todo: false,
    });
    assert.deepStrictEqual(yield* shown, ["saved", true]);
    yield* act("unflag");
    assert.deepStrictEqual(yield* shown, [undefined, false]);
    yield* act("flag", { todo: true });
    assert.deepStrictEqual(yield* shown, ["todo", false]);
    assert.strictEqual(yield* todos, 1);
    yield* act("done");
    assert.deepStrictEqual(yield* shown, ["done", false]);
    assert.strictEqual(yield* todos, 0);
    yield* act("reopen");
    assert.deepStrictEqual(yield* shown, ["todo", false]);
    yield* act("unflag");
    assert.deepStrictEqual(yield* shown, [undefined, false]);
    yield* act("flag", { todo: true });
    yield* act("flag", { todo: false });
    assert.deepStrictEqual(yield* shown, ["saved", true]);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("raises a reminder of a post for the channel's profiles, and tells no agent", () =>
  Effect.gen(function* () {
    yield* seed;
    const sql = yield* SqlClient.SqlClient;
    const at = "2026-01-01T00:00:00.000Z";
    yield* sql`INSERT INTO profiles VALUES ('work', 'Work', 's', 'c', 0, 1, ${at}, ${at}),
      ('personal', 'Personal', 's', 'c', 1, 0, ${at}, ${at}),
      ('study', 'Study', 's', 'c', 2, 0, ${at}, ${at})`;
    yield* sql`UPDATE orchestration_v2_projection_threads
      SET payload_json = '{"homeProfileId":"personal"}' WHERE thread_id = 't2'`;
    const { act, post } = yield* aPost;
    const notifications = yield* NotificationService;
    const events = yield* inbox;
    const user = { kind: "user", id: "user" } as const;
    const alerts = notifications
      .pageChannel({ channelId: ChannelId.make(ALERTS_ID) })
      .pipe(Effect.map(({ posts }) => posts.map(({ title }) => title)));
    const owners = [];
    for (const belongsTo of [
      { kind: "profiles", ids: [ProfileId.make("study"), ProfileId.make("personal")] },
      { kind: "profiles", ids: [ProfileId.make("personal"), ProfileId.make("work")] },
      { kind: "all" },
    ] satisfies ReadonlyArray<ChannelProfiles>) {
      yield* notifications.dispatchChannel(
        { type: "channel.set-profiles", channelId: post.channelId, belongsTo },
        user,
      );
      yield* act("flag", { todo: false });
      yield* act("remind", { remindAt: yield* inHours(1) });
      yield* TestClock.adjust("1 hour");
      yield* Queue.take(events);
      const [raised] = yield* sql<{ home: string | null }>`
        SELECT author_profile_id AS home FROM notifications
        WHERE channel_id = ${ALERTS_ID} ORDER BY updated_at DESC, channel_sequence DESC LIMIT 1`;
      owners.push(raised?.home);
      assert.include(yield* alerts, "Reminder: saved message in a channel");
      // Not even one that reads both the channel and the alerts of the reminder's profile.
      for (const agent of ["t1", "t2"])
        assert.deepStrictEqual(
          yield* alerts.pipe(actingFor({ threadId: ThreadId.make(agent) })),
          [],
        );
    }
    assert.deepStrictEqual(owners, ["personal", null, null]);

    // A reminder of a thread's message stays with that thread's profile.
    yield* update("t2", "m3", "flag");
    yield* update("t2", "m3", "remind", { remindAt: yield* inHours(1) });
    yield* TestClock.adjust("1 hour");
    yield* Queue.take(events);
    const own = alerts.pipe(actingFor({ threadId: ThreadId.make("t2") }));
    assert.deepStrictEqual(yield* own, ["Reminder: saved message"]);
    assert.deepStrictEqual(yield* alerts.pipe(actingFor({ threadId: ThreadId.make("t1") })), []);
    const marking = act("flag", { todo: false }).pipe(actingFor({ threadId: ThreadId.make("t1") }));
    assert.strictEqual((yield* Effect.exit(marking))._tag, "Failure");
  }).pipe(Effect.provide(testLayer)),
);

it.effect("tells every device of each change of a mark, through the channel", () =>
  Effect.gen(function* () {
    yield* seed;
    const { act, post } = yield* aPost;
    const notifications = yield* NotificationService;
    const revision = notifications
      .listChannels()
      .pipe(
        Effect.map((channels) => channels.find(({ id }) => id === post.channelId)?.marksRevision),
      );
    const seen = [yield* revision];
    for (const change of [
      act("flag", { todo: true }),
      act("done"),
      act("reopen"),
      act("remind", { remindAt: yield* inHours(1) }),
      act("unflag"),
    ]) {
      yield* change;
      seen.push(yield* revision);
    }
    assert.deepStrictEqual(seen, [0, 1, 2, 3, 4, 5]);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("saves a post and its mark together or not at all", () =>
  Effect.gen(function* () {
    yield* seed;
    const { act, shown } = yield* aPost;
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TRIGGER in_the_way BEFORE UPDATE OF posts_revision ON channels
      BEGIN SELECT RAISE(ABORT, 'interrupted'); END`;
    assert.strictEqual((yield* Effect.exit(act("flag", { todo: false })))._tag, "Failure");
    yield* sql`DROP TRIGGER in_the_way`;
    assert.deepStrictEqual(yield* shown, [undefined, false]);
    assert.lengthOf(yield* list(undefined, true, ["channel-post"]), 0);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("lets nothing delete a post between finding and marking it", () => {
  const found = Deferred.makeUnsafe<void>();
  const slow = Layer.effect(
    NotificationService,
    Effect.map(NotificationService, (service) =>
      NotificationService.of({
        ...service,
        markedPost: (...post) =>
          service.markedPost(...post).pipe(
            Effect.tap(() => Deferred.succeed(found, undefined)),
            // Time enough for a deletion that does not have to wait.
            Effect.tap(() => Effect.repeat(Effect.yieldNow, { times: 200 })),
          ),
      }),
    ),
  );
  return Effect.gen(function* () {
    yield* seed;
    const { act, post } = yield* aPost;
    const sql = yield* SqlClient.SqlClient;
    const pruning = yield* Deferred.await(found).pipe(
      Effect.andThen(sql`DELETE FROM notifications WHERE channel_id = ${post.channelId}`),
      Effect.forkChild({ startImmediately: true }),
    );
    // The answer has the post's own time, so the post was still there.
    assert.isDefined((yield* act("flag", { todo: true }))?.messageCreatedAt);
    yield* Fiber.join(pruning);
  }).pipe(Effect.provide(serviceLayer.pipe(Layer.provide(slow), Layer.provideMerge(inboxLayer))));
});

it.effect(
  "sends marks on posts only to apps that can open them, and says when a post is gone",
  () =>
    Effect.gen(function* () {
      yield* seed;
      const { act, post } = yield* aPost;
      yield* act("flag", { todo: true });
      yield* update("t1", "m1", "flag");
      const listed = (sources?: ReadonlyArray<string>) =>
        list(undefined, true, sources).pipe(
          Effect.map((marks) =>
            marks.map(({ messageId, sourceGone }): [string, true | undefined] => [
              messageId,
              sourceGone,
            ]),
          ),
        );
      const { messageId } = channelPostMark(post.channelId, post.id);
      assert.deepStrictEqual(yield* listed(), [["m1", undefined]]);
      assert.deepStrictEqual(yield* listed(["question"]), [["m1", undefined]]);
      // Clients from before bookmarks ask without `bookmarks`.
      assert.deepStrictEqual(
        (yield* list()).map((mark) => mark.messageId),
        ["m1"],
      );
      assert.sameDeepMembers(yield* listed(["channel-post"]), [
        ["m1", undefined],
        [messageId, undefined],
      ]);
      // Nor does a thread show them.
      assert.lengthOf(yield* list("t1", true, ["channel-post"]), 1);

      const notifications = yield* NotificationService;
      const user = { kind: "user", id: "test" } as const;
      yield* notifications.dispatchChannel(
        {
          type: "channel.post-action",
          channelId: post.channelId,
          postId: post.id,
          action: { type: "delete" },
        },
        user,
      );
      assert.deepInclude(yield* listed(["channel-post"]), [messageId, true]);
      yield* notifications.dispatchChannel(
        { type: "channel.delete", channelId: post.channelId },
        user,
      );
      const [gone] = (yield* list(undefined, true, ["channel-post"])).filter(
        (mark) => mark.messageId === messageId,
      );
      assert.deepInclude(gone, { threadTitle: "Deleted channel", sourceGone: true });
      yield* act("unflag");
      assert.deepStrictEqual(yield* listed(["channel-post"]), [["m1", undefined]]);
    }).pipe(Effect.provide(testLayer)),
);

it.effect("reminds of a post with an alert that belongs to no thread", () =>
  Effect.gen(function* () {
    yield* seed;
    const { act, post } = yield* aPost;
    yield* act("flag", { todo: true });
    yield* act("remind", { remindAt: yield* inHours(1) });
    yield* TestClock.adjust("1 hour");
    const notifications = yield* NotificationService;
    const alerts = (yield* notifications.listChannels()).find(({ kind }) => kind === "alerts")!;
    const [alert] = (yield* notifications.pageChannel({ channelId: alerts.id })).posts;
    assert.strictEqual(alert?.title, "Reminder: saved message in a channel");
    assert.isNull(alert?.alert?.threadId);
    assert.deepStrictEqual(alert?.reminder, {
      messageId: channelPostMark(post.channelId, post.id).messageId,
      excerpt: "The shop is live",
    });
  }).pipe(Effect.provide(testLayer)),
);

it.effect("tells an open list of marks when a marked post goes, by hand or in a cleanup", () =>
  Effect.gen(function* () {
    yield* seed;
    const { act, post } = yield* aPost;
    const notifications = yield* NotificationService;
    const revision = notifications
      .listChannels()
      .pipe(
        Effect.map((channels) => channels.find(({ id }) => id === post.channelId)?.marksRevision),
      );
    const later = notifications.postChannel(
      { name: "Deploys", title: "Another one" },
      { kind: "system", id: "script" },
    );
    const deleted = (postId: number) =>
      notifications.dispatchChannel(
        {
          type: "channel.post-action",
          channelId: post.channelId,
          postId,
          action: { type: "delete" },
        },
        { kind: "user", id: "test" },
      );
    yield* act("flag", { todo: true });
    yield* act("done");
    assert.strictEqual(yield* revision, 2);
    yield* deleted((yield* later).id);
    assert.strictEqual(yield* revision, 2);
    // A finished to-do no longer keeps its post, so the cleanup before the next one takes it.
    yield* TestClock.adjust("100 days");
    const next = yield* later;
    assert.strictEqual(yield* revision, 3);
    const { threadId, messageId } = channelPostMark(post.channelId, next.id);
    yield* update(threadId, messageId, "flag", { todo: false });
    yield* deleted(next.id);
    assert.strictEqual(yield* revision, 5);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("shows a reminder of a channel's message only in the app, not in counts or pages", () =>
  Effect.gen(function* () {
    yield* seed;
    const { act } = yield* aPost;
    const notifications = yield* NotificationService;
    const raise = (title: string) =>
      notifications.raise({
        severity: "warning",
        title,
        source: { kind: "agent", threadId: ThreadId.make("t1") },
        threadId: null,
        projectId: null,
      });
    yield* raise("Before");
    yield* act("flag", { todo: true });
    yield* act("remind", { remindAt: yield* inHours(1) });
    yield* TestClock.adjust("1 hour");
    yield* raise("After");
    const count = (inApp: boolean) =>
      notifications.listChannels(inApp).pipe(
        Effect.map((channels) => {
          const alerts = channels.find(({ kind }) => kind === "alerts")!;
          return [alerts.unacknowledgedCount, alerts.newPostCount];
        }),
      );
    assert.deepStrictEqual(yield* count(true), [3, 3]);
    assert.deepStrictEqual(yield* count(false), [2, 2]);
    // As agents, the command line and outside programs read it.
    const first = yield* notifications.pageChannelByName("alerts", { limit: 1 });
    assert.deepStrictEqual(
      first.posts.map(({ title }) => title),
      ["After"],
    );
    const next = yield* notifications.pageChannelByName("alerts", {
      limit: 1,
      before: first.nextCursor!,
    });
    assert.deepStrictEqual([next.posts[0]?.title, next.nextCursor], ["Before", null]);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("takes up no mark of a post that is gone, but finishes and removes it", () =>
  Effect.gen(function* () {
    yield* seed;
    const { act, post } = yield* aPost;
    yield* act("flag", { todo: true });
    const notifications = yield* NotificationService;
    yield* notifications.dispatchChannel(
      {
        type: "channel.post-action",
        channelId: post.channelId,
        postId: post.id,
        action: { type: "delete" },
      },
      { kind: "user", id: "test" },
    );
    const left = list(undefined, true, ["channel-post"]);
    assert.isNotNull((yield* act("done"))?.doneAt);
    for (const action of ["reopen", "untodo", "todo"] as const) {
      const refused = yield* Effect.flip(act(action));
      assert.strictEqual(
        refused.message,
        "This message was deleted. Its mark can only be finished or removed.",
      );
    }
    assert.isNotNull((yield* left)[0]?.doneAt);
    yield* act("unflag");
    assert.lengthOf(yield* left, 0);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("does not remind of a post that is gone, nor lets one be set for it", () =>
  Effect.gen(function* () {
    yield* seed;
    const { act, post } = yield* aPost;
    yield* act("flag", { todo: true });
    yield* act("remind", { remindAt: yield* inHours(1) });
    const notifications = yield* NotificationService;
    yield* notifications.dispatchChannel(
      {
        type: "channel.post-action",
        channelId: post.channelId,
        postId: post.id,
        action: { type: "delete" },
      },
      { kind: "user", id: "test" },
    );
    yield* TestClock.adjust("2 hours");
    const alerts = (yield* notifications.listChannels()).find(({ kind }) => kind === "alerts")!;
    assert.lengthOf((yield* notifications.pageChannel({ channelId: alerts.id })).posts, 0);
    const again = yield* Effect.flip(act("remind", { remindAt: yield* inHours(1) }));
    assert.match(again.message, /only be finished or removed/);
    yield* act("remind");
  }).pipe(Effect.provide(testLayer)),
);
