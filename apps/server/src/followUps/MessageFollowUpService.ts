import {
  markedChannel,
  markSource,
  MESSAGE_FOLLOW_UP_EXCERPT_MAX_LENGTH,
  MessageFollowUp,
  MessageFollowUpError,
  MessageId,
  ProjectId,
  SideChatAnchor,
  ThreadId,
  type MessageFollowUpListInput,
  type MessageFollowUpUpdateInput,
} from "@weave/contracts";
import { readableMessageText } from "@weave/shared/composerContextReferences";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberHandle from "effect/FiberHandle";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";

import { actingFor } from "../profiles/callerHome.ts";
import { channelOwner } from "../profiles/channels.ts";
import { makeStoreReads } from "../profiles/homes.ts";
import { NotificationService } from "../notifications/NotificationService.ts";
import { ThreadWorkspace } from "../threadWorkspace/ThreadWorkspace.ts";
import { messageSearchText } from "../orchestration-v2/messageSearchIndex.ts";
import { sentMessageFromToolItem } from "@weave/shared/toolOutput";

const REMINDER_RETRY = Duration.minutes(1);
const REMINDER_BATCH = 100;
const SAVED = {
  message: "message",
  question: "question",
  "channel-post": "message in a channel",
} as const;
const REMINDER_TIMESTAMP =
  /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

function normalizeReminderTime(input: string): string | null {
  if (!REMINDER_TIMESTAMP.test(input)) return null;
  const date = input.slice(0, 10);
  const midnight = DateTime.make(`${date}T00:00:00Z`);
  if (Option.isNone(midnight) || DateTime.formatIso(midnight.value).slice(0, 10) !== date)
    return null;
  const utc = Option.map(DateTime.make(input), DateTime.formatIso);
  return Option.getOrNull(Option.filter(utc, (value) => value.length === 24));
}

/** Per-environment message bookmarks for the user. No MCP tool or provider context reads this. */
export class MessageFollowUpService extends Context.Service<
  MessageFollowUpService,
  {
    readonly list: (
      input: MessageFollowUpListInput,
    ) => Effect.Effect<ReadonlyArray<MessageFollowUp>, MessageFollowUpError>;
    readonly update: (
      input: MessageFollowUpUpdateInput,
    ) => Effect.Effect<MessageFollowUp | null, MessageFollowUpError>;
  }
>()("weave/followUps/MessageFollowUpService") {}

const FollowUpRow = Schema.Struct({
  ...MessageFollowUp.fields,
  id: Schema.String,
  role: Schema.Literals(["user", "assistant"]),
  anchor: Schema.NullOr(Schema.fromJsonString(SideChatAnchor)),
  messageCreatedAt: Schema.NullOr(MessageFollowUp.fields.flaggedAt),
  todo: Schema.Number,
  note: Schema.NullOr(Schema.String),
  remindAt: Schema.NullOr(MessageFollowUp.fields.flaggedAt),
});
const decodeRows = Schema.decodeUnknownEffect(Schema.Array(FollowUpRow));
const encodeAnchor = Schema.encodeEffect(Schema.fromJsonString(SideChatAnchor));
const decodePayload = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

const followUpExcerpt = (text: string) => {
  const line = readableMessageText(text)
    .split("\n")
    .map((part) => part.trim())
    .find((part) => part.length > 0);
  if (line === undefined) return "";
  return line.length > MESSAGE_FOLLOW_UP_EXCERPT_MAX_LENGTH
    ? `${line.slice(0, MESSAGE_FOLLOW_UP_EXCERPT_MAX_LENGTH - 1)}…`
    : line;
};

const storageError = (cause: { readonly message: string }) =>
  new MessageFollowUpError({ code: "storage", message: cause.message });

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const notifications = yield* NotificationService;
  const workspaces = yield* ThreadWorkspace;

  // A mark belongs to a thread, or to a channel where it marks a post. See `channelPostMark`.
  const onChannel = sql`f.thread_id GLOB 'channel:*'`;
  const owners = sql`LEFT JOIN orchestration_v2_projection_threads t ON t.thread_id = f.thread_id
      LEFT JOIN channels c ON f.thread_id = 'channel:' || c.id`;
  const isOwned = sql`((t.thread_id IS NOT NULL AND t.deleted_at IS NULL) OR ${onChannel})`;
  const post = sql`LEFT JOIN notifications n ON n.channel_id = c.id AND n.channel_sequence =
        CAST(substr(f.message_id, length('channel-post:' || c.id || ':') + 1) AS INTEGER)`;
  const select = (where: Statement.Fragment) =>
    sql`SELECT f.bookmark_id AS "id", f.thread_id AS "threadId",
      coalesce(t.title, '# ' || c.name, 'Deleted channel') AS "threadTitle",
      f.message_id AS "messageId", f.role, f.anchor_json AS "anchor",
      coalesce(m.created_at, n.created_at) AS "messageCreatedAt", f.todo, f.excerpt, f.note, f.flagged_at AS "flaggedAt",
      f.done_at AS "doneAt", f.remind_at AS "remindAt"
      FROM message_bookmarks f ${owners}
      LEFT JOIN orchestration_v2_projection_messages m ON m.message_id = f.message_id
      ${post}
      WHERE ${isOwned} AND ${where}
      ORDER BY f.flagged_at DESC, f.message_id, f.bookmark_id`.pipe(
      Effect.flatMap(decodeRows),
      Effect.map((rows) =>
        rows.map(({ anchor, messageCreatedAt, todo, note, remindAt, ...row }): MessageFollowUp => ({
          ...row,
          // Rows saved before excerpts named their references hold the address.
          excerpt: followUpExcerpt(row.excerpt),
          todo: todo === 1,
          ...(note === null ? {} : { note }),
          ...(remindAt === null ? {} : { remindAt }),
          ...(anchor === null ? {} : { anchor }),
          ...(messageCreatedAt === null ? {} : { messageCreatedAt }),
        })),
      ),
    );

  // What a client before bookmarks knew as a follow-up.
  const legacyFollowUp = sql`f.passage_key = '' AND f.role = 'user' AND f.todo = 1`;

  // A question can go with a rewound turn, and its mark would then lead nowhere.
  const withSourceState = Effect.fn("MessageFollowUpService.withSourceState")(function* (
    marks: ReadonlyArray<MessageFollowUp>,
  ) {
    const saved = new Map<
      ThreadId,
      Effect.Success<ReturnType<typeof workspaces.readSaved>> | null
    >();
    return yield* Effect.forEach(marks, (mark) =>
      Effect.gen(function* () {
        const source = markSource(mark.messageId);
        if (source.kind === "message") return mark;
        // The post's time comes from the post itself.
        if (source.kind === "channel-post")
          return mark.messageCreatedAt === undefined
            ? { ...mark, sourceGone: true as const }
            : mark;
        // Unreadable is not gone, nor is a question older than the ones a long list reads.
        const workspace =
          saved.get(mark.threadId) ??
          (yield* workspaces.readSaved(mark.threadId).pipe(Effect.orElseSucceed(() => null)));
        saved.set(mark.threadId, workspace);
        const { questions = [], more = 1 } = workspace ?? {};
        return more > 0 || questions.some(({ id }) => id === source.questionId)
          ? mark
          : { ...mark, sourceGone: true as const };
      }),
    );
  });

  const list = Effect.fn("MessageFollowUpService.list")(function* (
    input: MessageFollowUpListInput,
  ) {
    const scope =
      input.threadId !== undefined
        ? sql`f.thread_id = ${input.threadId}`
        : input.bookmarks
          ? sql`1 = 1`
          : sql`f.done_at IS NULL`;
    const marks = yield* select(input.bookmarks ? scope : sql`${scope} AND ${legacyFollowUp}`);
    const known = marks.filter(({ messageId }) => {
      const { kind } = markSource(messageId);
      return kind === "message" || input.sources?.includes(kind) === true;
    });
    return yield* withSourceState(known);
  }, Effect.mapError(storageError));

  const notFound = (input: MessageFollowUpUpdateInput) =>
    new MessageFollowUpError({
      code: "not_found",
      message:
        input.action === "flag"
          ? `Message ${input.messageId} cannot be bookmarked in thread ${input.threadId}.`
          : `Message ${input.messageId} has no such bookmark.`,
    });

  const postGone = new MessageFollowUpError({
    code: "not_found",
    message: "This message was deleted. Its mark can only be finished or removed.",
  });

  // A message an agent showed through a tool call, which clients render as its own words.
  const sentToolMessage = Effect.fn("MessageFollowUpService.sentToolMessage")(function* (
    input: MessageFollowUpUpdateInput,
  ) {
    const [item] = yield* sql<{ readonly payload: string }>`
      SELECT payload_json AS payload FROM orchestration_v2_projection_turn_items
      WHERE turn_item_id = ${input.messageId} AND thread_id = ${input.threadId}
        AND type = 'dynamic_tool' AND status = 'completed'`;
    if (item === undefined) return undefined;
    const payload = yield* decodePayload(item.payload).pipe(Effect.orElseSucceed(() => null));
    if (!Predicate.isObject(payload)) return undefined;
    const text = sentMessageFromToolItem({
      toolName: typeof payload.toolName === "string" ? payload.toolName : null,
      output: payload.output,
    });
    return text === undefined ? undefined : { text, role: "assistant" };
  });

  // A question is kept whole and by its number, which its card shows beside the prompt.
  const markedQuestion = Effect.fn("MessageFollowUpService.markedQuestion")(function* (
    input: MessageFollowUpUpdateInput,
    questionId: string,
  ) {
    if (input.anchor !== undefined) return undefined;
    const question = yield* workspaces
      .questionGet({ threadId: input.threadId, id: questionId })
      .pipe(Effect.mapError(storageError));
    return question && { text: `${question.id} · ${question.prompt}`, role: "assistant" };
  });

  const markedPost = Effect.fn("MessageFollowUpService.markedPost")(function* (
    input: MessageFollowUpUpdateInput,
    { channelId, postId }: { readonly channelId: string; readonly postId: number },
  ) {
    if (input.anchor !== undefined || markedChannel(input.threadId) !== channelId) return undefined;
    const post = yield* notifications
      .markedPost(channelId, postId)
      .pipe(Effect.mapError(storageError));
    return post ? { text: post.text, role: "assistant" } : undefined;
  });

  // Reminders need no polling worker: one timer sleeps to the earliest due time, raises each due
  // reminder in the inbox and clears it. The first pass runs on start, so a reminder that came due
  // while the server was down is raised then. A failed raise keeps its reminder and retries.
  const raiseDueReminders = Effect.gen(function* () {
    const now = DateTime.formatIso(yield* DateTime.now);
    const live = sql`f.remind_at IS NOT NULL AND ${isOwned} AND (NOT ${onChannel} OR n.id IS NOT NULL)`;
    const due = yield* sql<{
      readonly bookmarkId: string;
      readonly threadId: string;
      readonly messageId: string;
      readonly excerpt: string;
      readonly remindAt: string;
      readonly projectId: string | null;
    }>`SELECT f.bookmark_id AS "bookmarkId", f.thread_id AS "threadId", f.message_id AS "messageId",
        f.excerpt, f.remind_at AS "remindAt", t.project_id AS "projectId"
      FROM message_bookmarks f ${owners} ${post}
      WHERE ${live} AND julianday(f.remind_at) <= julianday(${now})
      ORDER BY f.remind_at LIMIT ${REMINDER_BATCH}`;
    let retry = due.length === REMINDER_BATCH;
    for (const reminder of due) {
      const channelId = markedChannel(reminder.threadId);
      // A thread title may repeat the saved message. Keep OS alert text generic.
      const raised = yield* notifications
        .raise({
          severity: "warning",
          title: `Reminder: saved ${SAVED[markSource(reminder.messageId).kind]}`,
          source: {
            kind: "bookmark",
            bookmarkId: reminder.bookmarkId,
            messageId: MessageId.make(reminder.messageId),
            ...(reminder.excerpt === "" ? {} : { excerpt: followUpExcerpt(reminder.excerpt) }),
          },
          threadId: channelId === null ? ThreadId.make(reminder.threadId) : null,
          projectId: reminder.projectId === null ? null : ProjectId.make(reminder.projectId),
          dedupeKey: reminder.remindAt,
        })
        .pipe(
          actingFor(
            channelId === null
              ? { threadId: ThreadId.make(reminder.threadId) }
              : { homeProfileId: yield* channelOwner(sql, channelId) },
          ),
          Effect.as(true),
          Effect.catch((cause) =>
            Effect.logWarning("Could not raise a bookmark reminder; retrying", {
              bookmarkId: reminder.bookmarkId,
              cause,
            }).pipe(Effect.as(false)),
          ),
        );
      if (!raised) {
        retry = true;
        continue;
      }
      // Only the raised time is cleared, so a reschedule made meanwhile still fires.
      yield* sql`UPDATE message_bookmarks SET remind_at = NULL
        WHERE bookmark_id = ${reminder.bookmarkId} AND remind_at = ${reminder.remindAt}`;
    }
    const [next] = yield* sql<{ readonly at: string }>`SELECT f.remind_at AS at
      FROM message_bookmarks f ${owners} ${post}
      WHERE ${live} AND julianday(f.remind_at) > julianday(${now})
      ORDER BY julianday(f.remind_at) LIMIT 1`;
    const at = Option.flatMap(Option.fromNullishOr(next?.at), DateTime.make);
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    const untilNext = Option.isNone(at) ? null : DateTime.toEpochMillis(at.value) - nowMs;
    const retryMs = Duration.toMillis(REMINDER_RETRY);
    if (!retry && (next === undefined || Option.isSome(at))) return untilNext;
    return untilNext === null ? retryMs : Math.min(untilNext, retryMs);
  });
  const reminderLoop = Effect.gen(function* () {
    while (true) {
      const delayMs = yield* raiseDueReminders.pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Bookmark reminder pass failed; retrying", { cause }).pipe(
            Effect.as(Duration.toMillis(REMINDER_RETRY)),
          ),
        ),
      );
      if (delayMs === null) return;
      yield* Effect.sleep(Duration.millis(Math.max(1, Math.ceil(delayMs))));
    }
  });
  const reminderWakes = yield* FiberHandle.make<void, never>();
  const scheduleReminders = FiberHandle.run(reminderWakes, reminderLoop).pipe(Effect.asVoid);
  yield* scheduleReminders;

  const update = Effect.fn("MessageFollowUpService.update")(
    function* (input: MessageFollowUpUpdateInput) {
      const source = markSource(input.messageId);
      const legacy =
        source.kind !== "channel-post" &&
        input.bookmarkId === undefined &&
        input.anchor === undefined &&
        input.todo === undefined;
      const key =
        input.bookmarkId !== undefined
          ? sql`f.thread_id = ${input.threadId} AND f.bookmark_id = ${input.bookmarkId}`
          : sql`f.thread_id = ${input.threadId} AND f.message_id = ${input.messageId}
              AND ${legacy ? legacyFollowUp : sql`f.passage_key = ''`}`;
      const now = DateTime.formatIso(yield* DateTime.now);
      const selectOne = (where: Statement.Fragment) =>
        select(where).pipe(Effect.map(([item]) => item ?? null));
      switch (input.action) {
        case "flag": {
          const { anchor } = input;
          if (anchor !== undefined && anchor.messageId !== input.messageId) {
            return yield* notFound(input);
          }
          const [stored] = yield* sql<{ readonly text: string | null; readonly role: string }>`
          SELECT ${messageSearchText(sql)} AS text, role FROM orchestration_v2_projection_messages messages
          WHERE message_id = ${input.messageId} AND thread_id = ${input.threadId}
            AND role IN ${legacy ? sql`('user')` : sql`('user', 'assistant')`}`;
          const message =
            stored ??
            (legacy
              ? undefined
              : source.kind === "question"
                ? yield* markedQuestion(input, source.questionId)
                : source.kind === "channel-post"
                  ? yield* markedPost(input, source)
                  : yield* sentToolMessage(input));
          if (message === undefined) return yield* notFound(input);
          const passageKey =
            anchor === undefined ? "" : `${anchor.start}:${anchor.end}:${anchor.text}`;
          const id = yield* random.uuidV4();
          // One statement, so concurrent identical requests converge on one row. A legacy flag
          // also makes an existing plain whole-message bookmark a to-do.
          const [row] = yield* sql<{ readonly bookmark_id: string }>`INSERT INTO message_bookmarks
            (bookmark_id, thread_id, message_id, passage_key, role, excerpt, anchor_json, todo, flagged_at)
          VALUES (${id}, ${input.threadId}, ${input.messageId}, ${passageKey}, ${message.role},
            ${followUpExcerpt(anchor?.text ?? message.text ?? "")},
            ${anchor === undefined ? null : yield* encodeAnchor(anchor)},
            ${input.todo === false ? 0 : 1}, ${now})
          ON CONFLICT (thread_id, message_id, passage_key)
            DO UPDATE SET todo = ${
              legacy
                ? sql`1`
                : source.kind === "channel-post"
                  ? sql`excluded.todo, done_at = NULL`
                  : sql`todo`
            }
          RETURNING bookmark_id`;
          return row === undefined
            ? null
            : yield* selectOne(sql`f.bookmark_id = ${row.bookmark_id}`);
        }
        case "note": {
          const note = input.note?.trim() || null;
          const [row] = yield* sql<{
            readonly bookmark_id: string;
          }>`UPDATE message_bookmarks AS f SET note = ${note} WHERE ${key} RETURNING bookmark_id`;
          if (row === undefined) return yield* notFound(input);
          return yield* selectOne(sql`f.bookmark_id = ${row.bookmark_id}`);
        }
        case "remind": {
          const remindAt =
            input.remindAt === undefined ? null : normalizeReminderTime(input.remindAt);
          if (input.remindAt !== undefined && remindAt === null)
            return yield* new MessageFollowUpError({
              code: "invalid_reminder",
              message: "Choose a valid reminder time with a time zone.",
            });
          // Nothing reminds of what is gone.
          if (
            remindAt !== null &&
            source.kind === "channel-post" &&
            (yield* markedPost(input, source)) === undefined
          )
            return yield* postGone;
          const [row] = yield* sql<{ readonly bookmark_id: string }>`UPDATE message_bookmarks AS f
            SET remind_at = ${remindAt} WHERE ${key} RETURNING bookmark_id`;
          if (row === undefined) return yield* notFound(input);
          return yield* selectOne(sql`f.bookmark_id = ${row.bookmark_id}`);
        }
        case "unflag":
          // The pending reminder goes with the row; the next wake finds nothing to raise.
          yield* sql`DELETE FROM message_bookmarks AS f WHERE ${key}`;
          return null;
        case "done":
        case "reopen":
        case "todo":
        case "untodo": {
          // What is gone can be finished or removed, but not taken up again.
          if (
            source.kind === "channel-post" &&
            input.action !== "done" &&
            (yield* markedPost(input, source)) === undefined
          )
            return yield* postGone;
          // Only a to-do can be done; leaving to-do drops its done state.
          const change =
            input.action === "todo"
              ? sql`todo = 1`
              : input.action === "untodo"
                ? sql`todo = 0, done_at = NULL`
                : sql`done_at = ${input.action === "done" ? sql`coalesce(done_at, ${now})` : sql`NULL`}`;
          const onlyTodo =
            input.action === "done" || input.action === "reopen" ? sql`AND f.todo = 1` : sql``;
          const [row] = yield* sql<{
            readonly bookmark_id: string;
          }>`UPDATE message_bookmarks AS f SET ${change} WHERE ${key} ${onlyTodo} RETURNING bookmark_id`;
          if (row === undefined) return yield* notFound(input);
          return yield* selectOne(sql`f.bookmark_id = ${row.bookmark_id}`);
        }
      }
    },
    Effect.catchTags({
      SqlError: (cause) => Effect.fail(storageError(cause)),
      SchemaError: (cause) => Effect.fail(storageError(cause)),
    }),
  );

  const updateAndTell = Effect.fn("MessageFollowUpService.updateAndTell")(function* (
    input: MessageFollowUpUpdateInput,
  ) {
    const onPost = markSource(input.messageId).kind === "channel-post";
    // In one step, so that no limit of the channel deletes a post between finding and marking it.
    const result = yield* onPost
      ? sql
          .withTransaction(update(input))
          .pipe(Effect.catchTags({ SqlError: (cause) => Effect.fail(storageError(cause)) }))
      : update(input);
    // Not before the transaction ended, whose connection the timer would keep.
    if (input.action === "remind") yield* scheduleReminders;
    // The post shows its mark itself.
    if (onPost) yield* notifications.publishChannels();
    return result;
  });

  const store = MessageFollowUpService.of({ list, update: updateAndTell });
  const failed = () => new MessageFollowUpError({ code: "storage", message: "Out of reach." });
  return makeStoreReads(sql, failed).declareStore(store, { forServer: ["list", "update"] });
});

export const layer = Layer.effect(MessageFollowUpService, make);
