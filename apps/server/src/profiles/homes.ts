import {
  GroupError,
  GroupId,
  ProfileId,
  ThreadId,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
} from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import { callerHome } from "./callerHome.ts";
import { makeReads } from "./declaredReads.ts";

type Homes = Pick<OrchestrationV2AppThread, "homeProfileId" | "shownInProfileIds">;

const decodeProfileIds = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Array(ProfileId)));

/** Where a thread is listed, from its stored home and visits. */
export const decodeHomes = Effect.fnUntraced(function* (
  home: ProfileId | null,
  shown: string | null,
) {
  const homes: Homes = {
    ...(home === null ? {} : { homeProfileId: home }),
    ...(shown === null ? {} : { shownInProfileIds: yield* decodeProfileIds(shown) }),
  };
  return homes;
});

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

/**
 * The home that the user's app asks for, undefined for the first profile. One that does not exist
 * is an error: the work would run in the first profile with what was chosen for another.
 */
export const askedHome = Effect.fn("profiles.askedHome")(function* (
  sql: SqlClient.SqlClient,
  profileId: ProfileId | undefined,
) {
  if (profileId === undefined) return undefined;
  const [row] = yield* sql<{ readonly is_first: number }>`
    SELECT is_first FROM profiles WHERE profile_id = ${profileId}
  `;
  if (row === undefined) return yield* new GroupError({ reason: "profile-not-found" });
  return row.is_first === 1 ? undefined : profileId;
});

/** The profile a thread belongs to; undefined for the first one and for a thread that is unknown. */
export const threadHome = Effect.fn("profiles.threadHome")(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
) {
  return (yield* readHomes(sql, threadId))?.homeProfileId;
});

/** The name of the first profile, whose threads alone can work on other computers. */
export const firstProfileName = Effect.fn("profiles.firstProfileName")(function* (
  sql: SqlClient.SqlClient,
) {
  const [row] = yield* sql<{ readonly name: string }>`
    SELECT name FROM profiles WHERE is_first = 1
  `;
  return row?.name ?? "the first profile";
});

/** Whether there is a second profile, so that anything can be out of reach. */
const hasProfiles = (sql: SqlClient.SqlClient) =>
  Effect.map(sql`SELECT 1 FROM profiles LIMIT 1`, (rows) => rows.length > 0);

/** The profile the calling agent is kept to; see `callerHome`. */
export const agentHome = (sql: SqlClient.SqlClient) =>
  callerHome(
    (threadId) =>
      Effect.map(threadHome(sql, threadId), (homeProfileId) =>
        homeProfileId === undefined ? {} : { homeProfileId },
      ),
    hasProfiles(sql),
  );

// A thread's stored home and visits, word for word as migration 169 indexes them. One unreadable
// thread must not end every read across the others.
const READABLE_HOME =
  "CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.homeProfileId') END";
const READABLE_VISITS =
  "CASE WHEN json_valid(payload_json) THEN payload_json -> '$.shownInProfileIds' END";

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

/** @internal The threads that belong to another profile than `home`. */
export const threadsElsewhereQuery = (sql: SqlClient.SqlClient, home: ProfileId | undefined) =>
  sql<{ readonly thread_id: ThreadId }>`
    SELECT thread_id FROM orchestration_v2_projection_threads
    WHERE EXISTS (SELECT 1 FROM profiles) AND ${sql.literal(READABLE_HOME)} IS NOT ${home ?? null}
  `;

/** The threads, among these or among all, that belong to another profile than `home`. */
export const threadsElsewhere = Effect.fn("profiles.threadsElsewhere")(function* (
  sql: SqlClient.SqlClient,
  home: ProfileId | undefined,
  threadIds?: ReadonlyArray<ThreadId>,
) {
  if (threadIds?.length === 0) return new Set<ThreadId>();
  const all = threadsElsewhereQuery(sql, home);
  const rows = yield* threadIds === undefined
    ? all
    : sql<{ readonly thread_id: ThreadId }>`
        ${all} AND thread_id IN (SELECT value FROM json_each(${yield* encodeIds(threadIds)}))
      `;
  return new Set(rows.map(({ thread_id }) => thread_id));
});

/** @internal The query of `threadsNotListed`, for a profile and the home it is stored as. */
export const threadsNotListedQuery = (
  sql: SqlClient.SqlClient,
  home: ProfileId | undefined,
  profileId: ProfileId,
) => sql<{ readonly thread_id: ThreadId }>`
  ${threadsElsewhereQuery(sql, home)}
    AND NOT EXISTS (
      SELECT 1 FROM json_each(${sql.literal(READABLE_VISITS)}) WHERE value = ${profileId}
    )
`;

/** The threads that a profile does not list for the user: at home elsewhere, and not visiting. */
export const threadsNotListed = Effect.fn("profiles.threadsNotListed")(function* (
  sql: SqlClient.SqlClient,
  profileId: ProfileId,
) {
  const home = yield* storedHome(sql, profileId);
  const rows = yield* threadsNotListedQuery(sql, home, profileId);
  return new Set(rows.map(({ thread_id }) => thread_id));
});

/** The kinds of `declaredReads.ts` for a store that has queries of its own. */
export const makeStoreReads = <E>(
  sql: SqlClient.SqlClient,
  failed: (cause: SqlError | Schema.SchemaError | string) => E,
  /** A store without `ofThread` needs none. */
  notFound: () => E = () => failed("The thread is out of reach."),
) =>
  makeReads({
    getHome: (threadId) => Effect.mapError(readThreadHome(sql, threadId), failed),
    hasProfiles: Effect.mapError(hasProfiles(sql), failed),
    elsewhere: (home) => Effect.mapError(threadsElsewhere(sql, home), failed),
    notFound,
  });

/**
 * A thread's stored home and visits as `home` and `shown`, for `decodeHomes`. Read only once a
 * second profile exists.
 */
export const homesIn = (sql: SqlClient.SqlClient, payload: string) =>
  sql.literal(
    `CASE WHEN EXISTS (SELECT 1 FROM profiles) THEN json_extract(${payload}, '$.homeProfileId') END AS home,
     CASE WHEN EXISTS (SELECT 1 FROM profiles) THEN json_extract(${payload}, '$.shownInProfileIds') END AS shown`,
  );

/* Runs for every stored thread event; the enclosing commit owns the span. */
const readHomes = Effect.fnUntraced(function* (sql: SqlClient.SqlClient, threadId: ThreadId) {
  const [row] = yield* sql<{ readonly home: ProfileId | null; readonly shown: string | null }>`
    SELECT ${homesIn(sql, "payload_json")}
    FROM orchestration_v2_projection_threads WHERE thread_id = ${threadId}
  `;
  if (row === undefined) return undefined;
  return yield* decodeHomes(row.home, row.shown);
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
                : yield* askedHome(sql, asked);
        homes = home === undefined ? {} : { homeProfileId: home };
      } else homes = yield* homesOf(thread.id);
      settled.set(thread.id, homes ?? {});
      return { ...event, payload: { ...thread, ...homes } } as OrchestrationV2DomainEvent;
    }),
    { concurrency: 1 },
  );
});
