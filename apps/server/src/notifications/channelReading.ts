import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";

const encodePosts = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Array(Schema.Tuple([Schema.Int, Schema.NullOr(Schema.Int)]))),
);

/**
 * What of a channel is read. Its position covers every post up to it, and `notifications.seen` says
 * where a single post differs: 1 for read, a negative number for a mark as unread, which it names. The position only moves forward, as far as nothing unread is left
 * behind it, so that apps that know nothing else are never ahead. See docs/internals/channel-reading.md.
 */
export const channelReading = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const awake = (now: string) =>
    sql`(snoozed_until IS NULL OR julianday(snoozed_until) <= julianday(${now}))`;
  const position = sql`(SELECT read_through FROM channels WHERE id = notifications.channel_id)`;
  // Nobody needs to read what they wrote, and what was found to be wrong never shows.
  const needsNoReading = (of = sql``) => sql`(CASE WHEN json_valid(${of}source_json) THEN
      json_extract(${of}source_json, '$.authorKind') IS 'user'
        AND json_extract(${of}source_json, '$.origin') IS NOT 'outside' ELSE 0 END
    OR CASE WHEN json_valid(${of}verification_json) THEN
      json_extract(${of}verification_json, '$.status') IS 'rejected' ELSE 0 END)`;

  /** Moves the position over what is read by now, and forgets the exceptions it then covers. */
  const settle = Effect.fnUntraced(function* (channelId: string) {
    yield* sql`UPDATE channels SET read_through = max(read_through, coalesce((
        SELECT min(channel_sequence) - 1 FROM notifications
        WHERE channel_id = channels.id AND channel_sequence > channels.read_through
          AND seen IS NOT 1 AND NOT ${needsNoReading()}
      ), (SELECT max(channel_sequence) FROM notifications WHERE channel_id = channels.id), 0))
      WHERE id = ${channelId}`;
    yield* sql`UPDATE notifications SET seen = NULL
      WHERE channel_id = ${channelId} AND seen = 1 AND channel_sequence <= ${position}`;
  });

  /**
   * Everything up to a post is read, except alerts that sleep now or slept when the user decided so.
   * What the user marked as unread stays, unless they asked for `everything`: apps also send this for
   * what was merely on screen, and older ones do not know of the mark.
   */
  const readTo = Effect.fnUntraced(function* (
    channelId: string,
    postId: Statement.Fragment,
    now: string,
    { everything = false, decidedAt = now } = {},
  ) {
    const wasAwake = sql`(${awake(now)} AND ${awake(decidedAt)})`;
    yield* sql`UPDATE channels SET read_through = max(read_through, min(${postId}, coalesce((
        SELECT min(channel_sequence) - 1 FROM notifications
        WHERE channel_id = channels.id AND channel_sequence > channels.read_through
          AND NOT ${wasAwake}
      ), ${postId}))) WHERE id = ${channelId}`;
    yield* sql`UPDATE notifications SET seen = 1 WHERE channel_id = ${channelId}
      AND channel_sequence <= (SELECT ${postId} FROM channels WHERE id = ${channelId})
      AND ${wasAwake}
      AND ((seen IS NULL AND channel_sequence > ${position}) OR (${everything} AND seen < 0))`;
    yield* settle(channelId);
  });

  /** Posts that were on screen. One marked as unread counts only where the app saw that very mark. */
  const markSeen = Effect.fnUntraced(function* (
    channelId: string,
    posts: ReadonlyArray<{ readonly postId: number; readonly mark?: number }>,
    now: string,
  ) {
    const were = yield* encodePosts(posts.map(({ postId, mark }) => [postId, mark ?? null]));
    yield* sql`UPDATE notifications SET seen = 1 WHERE channel_id = ${channelId}
      AND channel_sequence IN ${sql.in(posts.map(({ postId }) => postId))} AND ${awake(now)}
      AND EXISTS (SELECT 1 FROM json_each(${were}) post
        WHERE json_extract(post.value, '$[0]') = notifications.channel_sequence
          AND json_extract(post.value, '$[1]') IS notifications.seen)
      AND (seen < 0 OR channel_sequence > ${position})`;
    yield* settle(channelId);
  });

  /** The user's own word on one post. */
  const markPost = Effect.fnUntraced(function* (
    channelId: string,
    postId: number,
    seen: boolean,
    now: string,
  ) {
    const post = sql`channel_id = ${channelId} AND channel_sequence = ${postId}`;
    if (!seen) {
      // A number that no earlier mark had, small enough for JSON.
      yield* sql`UPDATE notifications SET seen = -1 - abs(random() % 1000000000000) WHERE ${post}`;
      return;
    }
    yield* sql`UPDATE notifications SET seen = 1 WHERE ${post} AND ${awake(now)}
      AND (seen < 0 OR (seen IS NULL AND channel_sequence > ${position}))`;
    yield* settle(channelId);
  });

  /** Whether the user has yet to read a post `n` of a channel `c`. */
  const isNew = sql`((n.seen < 0 OR (n.seen IS NULL AND n.channel_sequence > c.read_through))
    AND NOT ${needsNoReading(sql`n.`)})`;

  return { readTo, markSeen, markPost, isNew };
});
