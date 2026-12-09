import {
  Group,
  GroupError,
  GroupId,
  GroupMembership,
  GroupMembershipId,
  GroupProjection,
  GroupTrackerLinkId,
  NonNegativeInt,
  type CommandId,
  type EnvironmentId,
  type GroupThreadSource,
  type OrchestrationV2DomainEvent,
  type ScopedThreadRef,
} from "@weave/contracts";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import type * as SqlClient from "effect/sql/SqlClient";
import { GroupDecision } from "./GroupDecision.ts";

const readSnapshot = Schema.decodeUnknownEffect(
  Schema.Struct({
    sequence: NonNegativeInt,
    groups: Schema.fromJsonString(Schema.Array(Group)),
    memberships: Schema.fromJsonString(Schema.Array(GroupMembership)),
  }),
);

const GroupChange = Schema.Struct({
  groups: Schema.Array(Group),
  memberships: Schema.Array(GroupMembership),
  deletedGroupIds: Schema.Array(GroupId),
  deletedMembershipIds: Schema.Array(GroupMembershipId),
  deletedTrackerLinkIds: Schema.Array(GroupTrackerLinkId),
});
type GroupChange = typeof GroupChange.Type;

const encodeIds = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)));
const encodeChange = Schema.encodeEffect(Schema.fromJsonString(GroupChange));
const encodeGroup = Schema.encodeEffect(Schema.fromJsonString(Group));
const encodeMembership = Schema.encodeEffect(Schema.fromJsonString(GroupMembership));

/** Read one consistent snapshot. A thread filter includes only its groups and memberships. */
export const readGroupProjection = Effect.fn("GroupStore.readProjection")(function* (
  sql: SqlClient.SqlClient,
  thread?: ScopedThreadRef,
) {
  const memberFilter =
    thread === undefined
      ? sql`1`
      : sql`thread_id = ${thread.threadId} AND thread_environment_id = ${thread.environmentId}`;
  const groupFilter =
    thread === undefined
      ? sql`1`
      : sql`group_id IN (
        SELECT group_id FROM orchestration_group_membership_projection WHERE ${memberFilter}
      )`;
  const [snapshot] = yield* sql`
    SELECT
      COALESCE((SELECT MAX(sequence) FROM orchestration_group_events), 0) AS sequence,
      (SELECT json_group_array(json(payload_json)) FROM orchestration_group_projection
        WHERE ${groupFilter}) AS groups,
      (SELECT json_group_array(json(payload_json)) FROM orchestration_group_membership_projection
        WHERE ${memberFilter}) AS memberships
  `.pipe(NodeSqliteClient.readOnly);
  return yield* readSnapshot(snapshot);
});

function groupChange(
  before: GroupProjection,
  after: ReturnType<GroupDecision["snapshot"]>,
): GroupChange {
  const previousGroups = new Set(before.groups);
  const previousMemberships = new Set(before.memberships);
  const groupIds = new Set(after.groups.map((group) => group.id));
  const membershipIds = new Set(after.memberships.map((member) => member.id));
  const nextLinks = new Set(
    after.groups.flatMap((group) => group.trackerLinks.map((link) => link.id)),
  );
  return {
    groups: after.groups.filter((group) => !previousGroups.has(group)),
    memberships: after.memberships.filter((membership) => !previousMemberships.has(membership)),
    deletedGroupIds: before.groups
      .filter((group) => !groupIds.has(group.id))
      .map((group) => group.id),
    deletedMembershipIds: before.memberships
      .filter((member) => !membershipIds.has(member.id))
      .map((member) => member.id),
    deletedTrackerLinkIds: before.groups.flatMap((group) =>
      group.trackerLinks.filter((link) => !nextLinks.has(link.id)).map((link) => link.id),
    ),
  };
}

/** Apply exactly the records named by the event in the same transaction as its append. */
const applyChange = Effect.fn("GroupStore.applyChange")(function* (
  sql: SqlClient.SqlClient,
  change: GroupChange,
) {
  if (change.deletedMembershipIds.length > 0) {
    yield* sql`DELETE FROM orchestration_group_membership_projection WHERE membership_id IN (
      SELECT value FROM json_each(${yield* encodeIds(change.deletedMembershipIds)})
    )`;
  }
  if (change.deletedGroupIds.length > 0) {
    yield* sql`DELETE FROM orchestration_group_projection WHERE group_id IN (
      SELECT value FROM json_each(${yield* encodeIds(change.deletedGroupIds)})
    )`;
  }
  for (const group of change.groups) {
    yield* sql`
      INSERT INTO orchestration_group_projection (group_id, payload_json)
      VALUES (${group.id}, ${yield* encodeGroup(group)})
      ON CONFLICT(group_id) DO UPDATE SET payload_json = excluded.payload_json
    `;
  }
  for (const member of change.memberships) {
    yield* sql`
      INSERT INTO orchestration_group_membership_projection
        (membership_id, group_id, thread_id, thread_environment_id, payload_json)
      VALUES
        (${member.id}, ${member.groupId}, ${member.thread.threadId}, ${member.thread.environmentId},
         ${yield* encodeMembership(member)})
      ON CONFLICT(membership_id) DO UPDATE SET group_id = excluded.group_id, payload_json = excluded.payload_json
    `;
  }
});

/** Commit a durable decision and its projection. The caller provides the transaction. */
export const recordGroupChange = Effect.fn("GroupStore.recordChange")(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly type:
      | "groups.dispatched"
      | "groups.imported"
      | "memberships.inherited"
      | "memberships.thread-deleted";
    readonly command?: { readonly id: CommandId; readonly requestDigest: string };
    readonly before: GroupProjection;
    readonly after: ReturnType<GroupDecision["snapshot"]>;
    readonly now: string;
  },
) {
  const change = groupChange(input.before, input.after);
  if (
    input.command === undefined &&
    Object.values(change).every((records) => records.length === 0)
  ) {
    return input.before.sequence;
  }
  const [row] = yield* sql<{ readonly sequence: number }>`
    INSERT INTO orchestration_group_events (event_id, event_type, command_id, request_digest, occurred_at, payload_json)
    VALUES (${SecureRandom.uuidV4Unsafe()}, ${input.type}, ${input.command?.id ?? null}, ${input.command?.requestDigest ?? null},
      ${input.now}, ${yield* encodeChange(change)})
    RETURNING sequence
  `;
  yield* applyChange(sql, change);
  return row!.sequence;
});

/** Decide membership changes at the commit point, where group and thread writes serialize. */
export const recordThreadGroupChanges = Effect.fn("GroupStore.recordThreadChanges")(function* (
  sql: SqlClient.SqlClient,
  event: OrchestrationV2DomainEvent,
  source?: GroupThreadSource & { readonly environmentId: EnvironmentId },
) {
  if (event.type !== "thread.created" && event.type !== "thread.deleted") return;
  const created = event.type === "thread.created";
  // Rewind archives are internal copies of a transcript, invisible as new work.
  const parentId =
    created && event.payload.lineage.contextArchive === undefined
      ? (source?.parentThreadId ?? event.payload.lineage.parentThreadId)
      : null;
  const memberOf = created ? parentId : event.threadId;
  if (memberOf === null && source === undefined) return;
  if (source === undefined) {
    const rows = yield* sql`
      SELECT 1 FROM orchestration_group_membership_projection WHERE thread_id = ${memberOf} LIMIT 1
    `;
    if (rows.length === 0) return;
  }

  const before = yield* readGroupProjection(sql);
  const now = DateTime.formatIso(event.occurredAt);
  const decision = new GroupDecision(before, now);
  if (created) {
    if (source !== undefined && !before.groups.some((group) => group.id === source.groupId)) {
      return yield* new GroupError({ reason: "group-not-found" });
    }
    if (source?.parentThreadId !== undefined) {
      const rows = yield* sql`
        SELECT 1 FROM orchestration_v2_projection_threads
        WHERE thread_id = ${source.parentThreadId} AND deleted_at IS NULL
      `;
      if (rows.length === 0) return yield* new GroupError({ reason: "thread-not-found" });
    }
    for (const membership of before.memberships) {
      if (
        membership.thread.threadId !== parentId ||
        (source !== undefined && membership.thread.environmentId !== source.environmentId)
      )
        continue;
      decision.addMember(
        membership.groupId,
        { ...membership.thread, threadId: event.threadId },
        GroupMembershipId.make(SecureRandom.uuidV4Unsafe()),
        { kind: "thread", ...membership.thread },
      );
    }
    if (source !== undefined) {
      decision.addMember(
        source.groupId,
        { environmentId: source.environmentId, threadId: event.threadId },
        GroupMembershipId.make(SecureRandom.uuidV4Unsafe()),
        source.parentThreadId === undefined
          ? { kind: "user" }
          : {
              kind: "thread",
              environmentId: source.environmentId,
              threadId: source.parentThreadId,
            },
      );
    }
  } else {
    for (const membership of before.memberships) {
      if (membership.thread.threadId === event.threadId) decision.removeThread(membership.thread);
    }
  }
  yield* recordGroupChange(sql, {
    type: created ? "memberships.inherited" : "memberships.thread-deleted",
    before,
    after: decision.snapshot(),
    now,
  });
});
