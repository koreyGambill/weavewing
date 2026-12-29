import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { IsoDateTime, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

/** Tags match by exact spelling and case after trimming. */
export const ThreadTag = TrimmedNonEmptyString.check(
  Schema.isMaxLength(64),
  Schema.makeFilter((value) =>
    /[\p{Cc}]/u.test(value) ? "A thread tag must be a single line of text." : true,
  ),
);
export type ThreadTag = typeof ThreadTag.Type;

/** Tags read back from storage or a peer. Lenient so a later tag rule never fails a whole thread. */
export const StoredThreadTags = Schema.Array(Schema.String).pipe(
  Schema.catchDecoding(() => Effect.succeedSome([])),
);

/** A tag an agent put on a thread; every other tag is the user's. */
export const AgentThreadTag = Schema.Struct({
  tag: Schema.String,
  /** The agent's thread. Absent for an agent outside this environment's threads. */
  threadId: Schema.optionalKey(ThreadId),
  at: IsoDateTime,
});
export type AgentThreadTag = typeof AgentThreadTag.Type;

/** Lenient like the tags, so one that cannot be read never fails a whole thread. */
export const StoredAgentThreadTags = Schema.Array(AgentThreadTag).pipe(
  Schema.catchDecoding(() => Effect.succeedSome([])),
);
