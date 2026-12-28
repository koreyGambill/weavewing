import { ChannelPost, ChannelReply, FeedMessageOrigin } from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

/** A post or an answer that tasks still have to hear about, as it was when it was stored. */
const ChannelWake = Schema.Struct({
  post: ChannelPost,
  channelName: Schema.String,
  /** Set when an answer under `post` was stored, not the post itself. */
  answer: Schema.optionalKey(ChannelReply),
  /** The post is an earlier one that a sender's identical linked report was folded into. */
  repeat: Schema.optionalKey(Schema.Literal(true)),
  /** Where the message was written; unknown counts as outside. */
  origin: Schema.optionalKey(FeedMessageOrigin),
  /** The post that `answer` is under came from outside. */
  postOutside: Schema.optionalKey(Schema.Literal(true)),
});
export type ChannelWake = typeof ChannelWake.Type;

const wakeJson = Schema.fromJsonString(ChannelWake);
const encodeWake = Schema.encodeEffect(wakeJson);
const decodeWake = Schema.decodeUnknownEffect(wakeJson);

/**
 * Stores a wake in the transaction that stores its message, so a restart in between loses neither.
 * A channel that no enabled task watches stores none.
 */
export const storeChannelWake = Effect.fn("ChannelWakes.store")(function* (wake: ChannelWake) {
  const sql = yield* SqlClient.SqlClient;
  const { channelId } = wake.post;
  yield* sql`INSERT INTO channel_wakes (channel_id, wake_json)
    SELECT ${channelId}, ${yield* encodeWake(wake)}
    WHERE EXISTS (SELECT 1 FROM scheduled_tasks WHERE enabled = 1
      AND json_extract(schedule_json, '$.event') = 'channel_post'
      AND json_extract(schedule_json, '$.channelId') = ${channelId})`;
});

/** The oldest stored wake. `wake` is null when it cannot be read. */
export const nextChannelWake = Effect.fn("ChannelWakes.next")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ id: number; wake_json: string }>`
    SELECT id, wake_json FROM channel_wakes ORDER BY id LIMIT 1`;
  if (row === undefined) return null;
  return { id: row.id, wake: Option.getOrNull(yield* Effect.option(decodeWake(row.wake_json))) };
});

export const dropChannelWake = Effect.fn("ChannelWakes.drop")(function* (id: number) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`DELETE FROM channel_wakes WHERE id = ${id}`;
});
