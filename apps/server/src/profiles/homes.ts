import {
  GroupError,
  GroupId,
  ProfileId,
  ThreadId,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
} from "@weave/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

import { callerHome } from "./callerHome.ts";

type Homes = Pick<OrchestrationV2AppThread, "homeProfileId" | "shownInProfileIds">;

const decodeProfileIds = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Array(ProfileId)));

const encodeIds = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)));

/** A home as it is stored: none for the first profile, and for one that no longer exists. */
export const storedHome = Effect.fn("profiles.storedHome")(function* (
  sql: SqlClient.SqlClient,
  profileId: ProfileId | undefined,
) {
  if (profileId === undefined) return undefined;
  const rows = yield* sql`
    SELECT 1 FROM profiles WHERE profile_id = ${profileId} AND is_first = 0
  `;
  return rows.length === 0 ? undefined : profileId;
});

/** The profile a thread belongs to; undefined for the first one and for a thread that is unknown. */
export const threadHome = Effect.fn("profiles.threadHome")(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
) {
  return (yield* readHomes(sql, threadId))?.homeProfileId;
});

/** The profile the calling agent is kept to; see `callerHome`. */
export const agentHome = (sql: SqlClient.SqlClient) =>
  callerHome((threadId) =>
    Effect.map(threadHome(sql, threadId), (homeProfileId) =>
      homeProfileId === undefined ? {} : { homeProfileId },
    ),
  );

/** The profile of an arc, goal or folder, which is the one its outermost container belongs to. */
export const groupHome = Effect.fn("profiles.groupHome")(function* (
  sql: SqlClient.SqlClient,
  groupId: GroupId,
) {
  const [row] = yield* sql<{ readonly home: ProfileId | null }>`
    WITH RECURSIVE above(group_id, parent_id, home) AS (
      SELECT group_id, parent_id, json_extract(payload_json, '$.homeProfileId')
      FROM orchestration_group_projection WHERE group_id = ${groupId}
      UNION
      SELECT parent.group_id, parent.parent_id, json_extract(parent.payload_json, '$.homeProfileId')
      FROM above JOIN orchestration_group_projection AS parent
        ON parent.group_id = above.parent_id
    )
    SELECT home FROM above WHERE parent_id IS NULL
  `;
  return row?.home ?? undefined;
});

/** The groups among all that belong to another profile than `home`, with everything in them. */
export const groupsElsewhere = Effect.fn("profiles.groupsElsewhere")(function* (
  sql: SqlClient.SqlClient,
  home: ProfileId | undefined,
) {
  const rows = yield* sql<{ readonly group_id: GroupId }>`
    WITH RECURSIVE elsewhere(group_id) AS (
      SELECT group_id FROM orchestration_group_projection
      WHERE EXISTS (SELECT 1 FROM profiles) AND parent_id IS NULL
        AND json_extract(payload_json, '$.homeProfileId') IS NOT ${home ?? null}
      UNION
      SELECT child.group_id FROM elsewhere JOIN orchestration_group_projection AS child
        ON child.parent_id = elsewhere.group_id
    )
    SELECT group_id FROM elsewhere
  `;
  return new Set(rows.map(({ group_id }) => group_id));
});

/** The threads, among these or among all, that belong to another profile than `home`. */
export const threadsElsewhere = Effect.fn("profiles.threadsElsewhere")(function* (
  sql: SqlClient.SqlClient,
  home: ProfileId | undefined,
  threadIds?: ReadonlyArray<ThreadId>,
) {
  if (threadIds?.length === 0) return new Set<ThreadId>();
  const rows = yield* sql<{ readonly thread_id: ThreadId }>`
    SELECT thread_id FROM orchestration_v2_projection_threads
    WHERE EXISTS (SELECT 1 FROM profiles)
      AND ${
        threadIds === undefined
          ? sql`1 = 1`
          : sql`thread_id IN (SELECT value FROM json_each(${yield* encodeIds(threadIds)}))`
      }
      AND json_extract(payload_json, '$.homeProfileId') IS NOT ${home ?? null}
  `;
  return new Set(rows.map(({ thread_id }) => thread_id));
});

/** The stored home in `payload`, read only once a second profile exists. */
const homeIn = (sql: SqlClient.SqlClient, payload: string) =>
  sql.literal(
    `CASE WHEN EXISTS (SELECT 1 FROM profiles) THEN json_extract(${payload}, '$.homeProfileId') END`,
  );

/* Runs for every stored thread event; the enclosing commit owns the span. */
const readHomes = Effect.fnUntraced(function* (sql: SqlClient.SqlClient, threadId: ThreadId) {
  const [row] = yield* sql<{ readonly home: ProfileId | null; readonly shown: string | null }>`
    SELECT ${homeIn(sql, "payload_json")} AS home,
      CASE WHEN EXISTS (SELECT 1 FROM profiles)
        THEN json_extract(payload_json, '$.shownInProfileIds') END AS shown
    FROM orchestration_v2_projection_threads WHERE thread_id = ${threadId}
  `;
  if (row === undefined) return undefined;
  const homes: Homes = {
    ...(row.home === null ? {} : { homeProfileId: row.home }),
    ...(row.shown === null ? {} : { shownInProfileIds: yield* decodeProfileIds(row.shown) }),
  };
  return homes;
});

/** A thread's id and home, for a check that needs nothing else of it; null when it is unknown. */
export const readThreadHome = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
) {
  const homes = yield* readHomes(sql, threadId);
  if (homes === undefined) return null;
  const { homeProfileId } = homes;
  return { id: threadId, ...(homeProfileId === undefined ? {} : { homeProfileId }) };
});

/** What a message about to be written quotes or reports, beside the thread it goes to. */
export interface Quoted {
  /** A linked computer's words, which count as the first profile's. */
  readonly fromLink?: true;
  readonly threadIds?: ReadonlyArray<ThreadId>;
  readonly groupIds?: ReadonlyArray<GroupId>;
}

/**
 * Set around the write of a message the server makes for an agent, with whose words or news it
 * holds. The write is refused unless all of that shares a profile with the thread it goes to.
 */
export const Quotes = Context.Reference<Quoted | undefined>("weave/profiles/Quotes", {
  defaultValue: () => undefined,
});

/** What a write names lies in another profile, now that it is written. */
export class BehindWallError extends Schema.TaggedError<BehindWallError>()("BehindWallError", {
  threadId: ThreadId,
}) {}

/**
 * The check that counts, made in the transaction that writes: whoever acts reaches every thread
 * the write names, and what it quotes belongs to the profile it goes to. A move commits before or
 * after it, never in between. `threadIds` begins with the thread written to.
 */
export const requireSameProfile = Effect.fn("profiles.requireSameProfile")(function* (
  sql: SqlClient.SqlClient,
  threadIds: ReadonlyArray<ThreadId>,
) {
  const [target] = threadIds;
  if (target === undefined) return;
  const caller = yield* agentHome(sql);
  const [beyond] =
    caller === undefined ? [] : yield* threadsElsewhere(sql, caller.homeProfileId, threadIds);
  if (beyond !== undefined) return yield* new BehindWallError({ threadId: beyond });
  const quoted = yield* Quotes;
  if (quoted === undefined) return;
  // A thread that is only now created goes where its creator belongs.
  const home = ((yield* readThreadHome(sql, target)) ?? caller)?.homeProfileId;
  const groups = yield* groupsElsewhere(sql, home);
  if (
    (quoted.fromLink === true && home !== undefined) ||
    (yield* threadsElsewhere(sql, home, quoted.threadIds ?? [])).size > 0 ||
    (quoted.groupIds ?? []).some((id) => groups.has(id))
  )
    return yield* new BehindWallError({ threadId: target });
});

/**
 * The one writer of a thread's home, in the transaction that stores the events. Many events carry
 * the whole thread as their author read it, perhaps before a move, so all but the first keep what
 * is stored. A new thread follows its parent, else the agent that starts it, else the user's choice.
 */
export const settleThreadHomes = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  events: ReadonlyArray<OrchestrationV2DomainEvent>,
  startedIn?: GroupId,
) {
  const created = events.some((event) => event.type === "thread.created");
  const caller = created ? yield* agentHome(sql) : undefined;
  if (
    caller !== undefined &&
    startedIn !== undefined &&
    (yield* groupsElsewhere(sql, caller.homeProfileId)).has(startedIn)
  )
    return yield* new GroupError({ reason: "group-not-found" });
  const settled = new Map<ThreadId, Homes>();
  const homesOf = (threadId: ThreadId) =>
    settled.has(threadId) ? Effect.succeed(settled.get(threadId)) : readHomes(sql, threadId);
  return yield* Effect.forEach(
    events,
    Effect.fnUntraced(function* (event) {
      if (!("lineage" in event.payload)) return event;
      const { homeProfileId: asked, shownInProfileIds: _shown, ...thread } = event.payload;
      let homes: Homes | undefined;
      if (event.type === "thread.created") {
        const { parentThreadId } = thread.lineage;
        const parent = parentThreadId === null ? undefined : yield* homesOf(parentThreadId);
        const home =
          parent !== undefined
            ? parent.homeProfileId
            : caller !== undefined && thread.createdBy !== "system"
              ? caller.homeProfileId
              : startedIn !== undefined
                ? yield* groupHome(sql, startedIn)
                : yield* storedHome(sql, asked);
        homes = home === undefined ? {} : { homeProfileId: home };
      } else homes = yield* homesOf(thread.id);
      settled.set(thread.id, homes ?? {});
      return { ...event, payload: { ...thread, ...homes } } as OrchestrationV2DomainEvent;
    }),
    { concurrency: 1 },
  );
});
