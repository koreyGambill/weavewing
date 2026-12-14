import {
  Group,
  GroupError,
  GroupHistoryActor,
  GroupHistoryChange,
  GroupOpenGoals,
  GroupId,
  GroupMembership,
  GroupMembershipId,
  GroupProjection,
  GroupTrackerLinkId,
  IsoDateTime,
  NonNegativeInt,
  type CommandId,
  type EnvironmentId,
  type GroupHistoryInput,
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

const encodeActor = Schema.encodeEffect(Schema.fromJsonString(GroupHistoryActor));
const encodeHistory = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(GroupHistoryChange)));
const decodeHistory = Schema.decodeUnknownEffect(
  Schema.Struct({
    sequence: NonNegativeInt,
    occurredAt: IsoDateTime,
    actor: Schema.fromJsonString(GroupHistoryActor),
    changes: Schema.fromJsonString(Schema.Array(GroupHistoryChange)),
  }),
);
const decodeOpenGoals = Schema.decodeUnknownEffect(Schema.fromJsonString(GroupOpenGoals));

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

/** Read the newest changes first, including after the initiative itself has been deleted. */
export const readGroupHistory = Effect.fn("GroupStore.readHistory")(function* (
  sql: SqlClient.SqlClient,
  input: GroupHistoryInput,
) {
  const limit = input.limit ?? 30;
  const rows = yield* sql`
    SELECT event.sequence, event.occurred_at AS "occurredAt", event.actor_json AS actor,
      history.changes_json AS changes
    FROM orchestration_initiative_history AS history
    JOIN orchestration_group_events AS event ON event.sequence = history.sequence
    WHERE history.initiative_id = ${input.initiativeId}
      ${input.beforeSequence === undefined ? sql`` : sql`AND history.sequence < ${input.beforeSequence}`}
    ORDER BY history.sequence DESC LIMIT ${limit + 1}
  `.pipe(NodeSqliteClient.readOnly);
  const entries = yield* Effect.forEach(rows.slice(0, limit), (row) => decodeHistory(row));
  return {
    entries,
    nextBeforeSequence: rows.length > limit ? (entries.at(-1)?.sequence ?? null) : null,
  };
});

/** Standalone forks are listed threads. Side chats, archives, and delegated work are not leads. */
export const initiativeLeadPredicate = (sql: SqlClient.SqlClient) => sql`
  json_extract(payload_json, '$.lineage.relationshipToParent') IS NOT 'subagent'
  AND json_extract(payload_json, '$.lineage.sideChat') IS NOT 1
  AND json_extract(payload_json, '$.lineage.contextArchive') IS NULL
  AND json_extract(payload_json, '$.delegatedFrom') IS NULL
`;

/** Indexed lookup of the lead's open goals, subgoals after their parent, and their links. */
export const readOpenGoals = Effect.fn("GroupStore.readOpenGoals")(function* (
  sql: SqlClient.SqlClient,
  lead: ScopedThreadRef,
) {
  const [row] = yield* sql<{ readonly goals: string }>`
    WITH RECURSIVE tree (group_id, payload_json, path) AS (
      SELECT goal.group_id, goal.payload_json,
        printf('%010d %s/%010d %s', json_extract(initiative.payload_json, '$.order'),
          initiative.group_id, json_extract(goal.payload_json, '$.order'), goal.group_id)
      FROM orchestration_group_projection AS initiative
      JOIN orchestration_group_projection AS goal ON goal.parent_id = initiative.group_id
      WHERE initiative.kind = 'initiative'
        AND initiative.lead_thread_id = ${lead.threadId}
        AND initiative.lead_environment_id = ${lead.environmentId}
        AND goal.kind = 'goal'
      UNION ALL
      SELECT child.group_id, child.payload_json,
        tree.path || printf('/%010d %s', json_extract(child.payload_json, '$.order'), child.group_id)
      FROM tree
      JOIN orchestration_group_projection AS child ON child.parent_id = tree.group_id
      WHERE child.kind = 'goal'
    )
    SELECT json_group_array(json_object(
      'goal', json(goal.payload_json),
      'memberships', json((
        SELECT json_group_array(json(membership.payload_json)
          ORDER BY json_extract(membership.payload_json, '$.order'), membership.membership_id)
        FROM orchestration_group_membership_projection AS membership
        WHERE membership.group_id = goal.group_id
      ))
    ) ORDER BY goal.path) AS goals
    FROM tree AS goal
    WHERE COALESCE(json_extract(goal.payload_json, '$.status'), 'active') IN ('active', 'needs_you')
      AND EXISTS (
        SELECT 1 FROM orchestration_v2_projection_threads
        WHERE thread_id = ${lead.threadId}
          AND deleted_at IS NULL
          AND ${initiativeLeadPredicate(sql)}
      )
  `.pipe(NodeSqliteClient.readOnly);
  return yield* decodeOpenGoals(row!.goals);
});

/** Preflight and commit both require an open goal in the local projection. */
export const requireOpenGoal = Effect.fn("GroupStore.requireOpenGoal")(function* (
  sql: SqlClient.SqlClient,
  goalId: GroupId,
) {
  const rows = yield* sql`
    SELECT 1 FROM orchestration_group_projection
    WHERE group_id = ${goalId} AND kind = 'goal'
      AND COALESCE(json_extract(payload_json, '$.status'), 'active') IN ('active', 'needs_you')
  `.pipe(NodeSqliteClient.readOnly);
  if (rows.length === 0) return yield* new GroupError({ reason: "goal-not-open" });
});

/**
 * Fails with `group-not-found` alike for a missing, closed, or non-initiative, non-goal group, and
 * for a goal whose initiative is closed or missing. A finished parent goal does not close its
 * open children; only the initiative at the top does.
 */
export const requireOpenQuestionTarget = Effect.fn("GroupStore.requireOpenQuestionTarget")(
  function* (sql: SqlClient.SqlClient, groupId: GroupId) {
    const chain = yield* sql<{ kind: string | null; closed: number }>`
      WITH RECURSIVE chain(group_id, parent_id, kind, closed, depth) AS (
        SELECT group_id, parent_id, kind,
          COALESCE(json_extract(payload_json, '$.status'), 'active') IN ('done', 'dropped'), 0
        FROM orchestration_group_projection WHERE group_id = ${groupId}
        UNION ALL
        SELECT parent.group_id, parent.parent_id, parent.kind,
          COALESCE(json_extract(parent.payload_json, '$.status'), 'active') IN ('done', 'dropped'),
          chain.depth + 1
        FROM orchestration_group_projection parent
        JOIN chain ON parent.group_id = chain.parent_id
        WHERE chain.depth < 64
      )
      SELECT kind, closed FROM chain ORDER BY depth
    `.pipe(NodeSqliteClient.readOnly);
    const [target] = chain;
    const initiative = chain.find((group) => group.kind === "initiative");
    const open =
      target !== undefined &&
      (target.kind === "initiative" || target.kind === "goal") &&
      !target.closed &&
      initiative !== undefined &&
      !initiative.closed;
    if (!open) return yield* new GroupError({ reason: "group-not-found" });
  },
);

function initiativeHistory(
  before: GroupProjection,
  after: ReturnType<GroupDecision["snapshot"]>,
  change: GroupChange,
) {
  const previousGroups = new Map(before.groups.map((group) => [group.id, group]));
  const previousMembers = new Map(before.memberships.map((member) => [member.id, member]));
  const nextGroups = new Map(after.groups.map((group) => [group.id, group]));
  const entries: Record<string, GroupHistoryChange[]> = {};
  function addAncestors(
    id: GroupId | undefined,
    groups: ReadonlyMap<GroupId, Group>,
    initiatives: Set<GroupId>,
  ) {
    for (
      let group = id === undefined ? undefined : groups.get(id);
      group !== undefined;
      group = group.parentId === null ? undefined : groups.get(group.parentId)
    ) {
      if (group.kind === "initiative") initiatives.add(group.id);
    }
  }
  function add(entry: GroupHistoryChange) {
    const initiatives = new Set<GroupId>();
    const beforeId = entry.entity === "group" ? entry.before?.id : entry.before?.groupId;
    const afterId = entry.entity === "group" ? entry.after?.id : entry.after?.groupId;
    addAncestors(beforeId, previousGroups, initiatives);
    addAncestors(afterId, nextGroups, initiatives);
    for (const id of initiatives) (entries[id] ??= []).push(entry);
  }
  for (const group of change.groups)
    add({ entity: "group", before: previousGroups.get(group.id) ?? null, after: group });
  for (const id of change.deletedGroupIds)
    add({ entity: "group", before: previousGroups.get(id)!, after: null });
  for (const member of change.memberships)
    add({ entity: "membership", before: previousMembers.get(member.id) ?? null, after: member });
  for (const id of change.deletedMembershipIds)
    add({ entity: "membership", before: previousMembers.get(id)!, after: null });
  return entries;
}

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
  // Moves and inserts can reuse a slot vacated elsewhere in the same batch.
  const replacedMembershipIds = [
    ...change.deletedMembershipIds,
    ...change.memberships.map(({ id }) => id),
  ];
  if (replacedMembershipIds.length > 0) {
    yield* sql`DELETE FROM orchestration_group_membership_projection WHERE membership_id IN (
      SELECT value FROM json_each(${yield* encodeIds(replacedMembershipIds)})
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
    readonly actor: GroupHistoryActor;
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
    INSERT INTO orchestration_group_events
      (event_id, event_type, command_id, request_digest, occurred_at, actor_json, payload_json)
    VALUES (${SecureRandom.uuidV4Unsafe()}, ${input.type}, ${input.command?.id ?? null},
      ${input.command?.requestDigest ?? null}, ${input.now}, ${yield* encodeActor(input.actor)},
      ${yield* encodeChange(change)})
    RETURNING sequence
  `;
  for (const [initiativeId, changes] of Object.entries(
    initiativeHistory(input.before, input.after, change),
  )) {
    yield* sql`INSERT INTO orchestration_initiative_history (initiative_id, sequence, changes_json)
      VALUES (${initiativeId}, ${row!.sequence}, ${yield* encodeHistory(changes)})`;
  }
  yield* applyChange(sql, change);
  return row!.sequence;
});

/** An explicit group start or a goal assigned by a delegating thread. */
export type GroupCreationMembership = { readonly environmentId: EnvironmentId } & (
  | GroupThreadSource
  | { readonly goalId: GroupId; readonly parentThreadId: ScopedThreadRef["threadId"] }
);

/** Decide membership changes at the commit point, where group and thread writes serialize. */
export const recordThreadGroupChanges = Effect.fn("GroupStore.recordThreadChanges")(function* (
  sql: SqlClient.SqlClient,
  event: OrchestrationV2DomainEvent,
  environmentId: EnvironmentId,
  creation?: GroupCreationMembership,
) {
  if (event.type !== "thread.created" && event.type !== "thread.deleted") return false;
  const created = event.type === "thread.created";
  const source = creation !== undefined && "groupId" in creation ? creation : undefined;
  const assignment = creation !== undefined && "goalId" in creation ? creation : undefined;
  // Rewind archives are internal copies of a transcript, invisible as new work.
  const parentId =
    created && event.payload.lineage.contextArchive === undefined
      ? (source?.parentThreadId ?? event.payload.lineage.parentThreadId)
      : null;
  const memberOf = created ? parentId : event.threadId;
  if (memberOf === null && creation === undefined) return false;
  if (creation === undefined) {
    const rows = yield* sql`
      SELECT 1 FROM orchestration_group_membership_projection
      WHERE thread_id = ${memberOf} AND thread_environment_id = ${environmentId} LIMIT 1
    `;
    if (rows.length === 0) return false;
  }

  const before = yield* readGroupProjection(sql);
  const now = DateTime.formatIso(event.occurredAt);
  const decision = new GroupDecision(before, now);
  let actor: GroupHistoryActor = { kind: "system" };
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
    const goals = new Set(
      before.groups.filter((group) => group.kind === "goal").map((group) => group.id),
    );
    for (const membership of before.memberships) {
      if (
        goals.has(membership.groupId) ||
        membership.thread.threadId !== parentId ||
        membership.thread.environmentId !== environmentId
      )
        continue;
      decision.addMember(
        membership.groupId,
        { ...membership.thread, threadId: event.threadId },
        GroupMembershipId.make(SecureRandom.uuidV4Unsafe()),
        { kind: "thread", ...membership.thread },
      );
    }
    if (assignment !== undefined) {
      const { environmentId, parentThreadId, goalId } = assignment;
      yield* requireOpenGoal(sql, goalId);
      actor = { kind: "thread", environmentId, threadId: parentThreadId };
      decision.addMember(
        goalId,
        { environmentId, threadId: event.threadId },
        GroupMembershipId.make(SecureRandom.uuidV4Unsafe()),
        actor,
      );
    }
    if (source !== undefined) {
      actor =
        source.parentThreadId === undefined
          ? { kind: "user" }
          : {
              kind: "thread",
              environmentId: source.environmentId,
              threadId: source.parentThreadId,
            };
      const thread = { environmentId: source.environmentId, threadId: event.threadId };
      decision.addMember(
        source.groupId,
        thread,
        GroupMembershipId.make(SecureRandom.uuidV4Unsafe()),
        actor,
      );
      // A user's first top-level thread in an initiative without a lead becomes its lead.
      if (
        parentId === null &&
        event.payload.lineage.sideChat !== true &&
        event.payload.lineage.contextArchive === undefined &&
        event.payload.lineage.relationshipToParent !== "subagent" &&
        event.payload.delegatedFrom == null
      )
        decision.leadIfNone(source.groupId, thread);
    }
  } else {
    decision.removeThread({ environmentId, threadId: event.threadId });
  }
  const sequence = yield* recordGroupChange(sql, {
    type: created ? "memberships.inherited" : "memberships.thread-deleted",
    before,
    after: decision.snapshot(),
    now,
    actor,
  });
  return sequence !== before.sequence;
});
