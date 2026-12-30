import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * The user's marks on channel posts, which are bookmarks like those on messages. Two triggers from
 * migration 167 keep `flagged`, which older apps and builds know, in step with a saved one, and give
 * a saved post or an open to-do a `kept_by`, so that no limit of its channel deletes it.
 */
export const channelPostMarks = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const markOf = sql`b.thread_id = 'channel:' || notifications.channel_id AND b.message_id =
    'channel-post:' || notifications.channel_id || ':' || notifications.channel_sequence`;

  const isOpenTodo = sql`EXISTS (SELECT 1 FROM message_bookmarks b
    WHERE ${markOf} AND b.todo = 1 AND b.done_at IS NULL)`;
  const mark = sql`(SELECT CASE WHEN b.todo = 0 THEN 'saved' WHEN b.done_at IS NULL THEN 'todo'
    ELSE 'done' END FROM message_bookmarks b WHERE ${markOf})`;

  return { isOpenTodo, mark };
});
