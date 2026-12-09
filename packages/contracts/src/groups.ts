import * as Schema from "effect/Schema";
import {
  CommandId,
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ScopedProjectRef, ScopedThreadRef } from "./environment.ts";

/** A globally unique group identifier. Generate a UUID before creating or importing a group. */
export const GroupId = Schema.String.check(Schema.isUUID()).pipe(Schema.brand("GroupId"));
export type GroupId = typeof GroupId.Type;

export const GroupKind = Schema.Literals(["group", "initiative"]);
export const GroupStatus = Schema.Literals(["active", "paused", "done"]);
const GroupNotes = Schema.String.check(Schema.isMaxLength(2_000));
const BriefRef = TrimmedNonEmptyString.check(Schema.isMaxLength(4_096));
export const GroupMembershipId = Schema.String.check(Schema.isUUID()).pipe(
  Schema.brand("GroupMembershipId"),
);
export const GroupTrackerLinkId = Schema.String.check(Schema.isUUID()).pipe(
  Schema.brand("GroupTrackerLinkId"),
);
export type GroupTrackerLinkId = typeof GroupTrackerLinkId.Type;

const TrackerLinkFields = {
  tracker: TrimmedNonEmptyString,
  target: Schema.Literals(["group", "project", "ticket"]),
  key: TrimmedNonEmptyString,
  url: Schema.optionalKey(TrimmedNonEmptyString),
  title: Schema.optionalKey(TrimmedNonEmptyString),
};

/** An uninterpreted reference to a tracker record. */
export const GroupTrackerLink = Schema.Struct({
  id: GroupTrackerLinkId,
  ...TrackerLinkFields,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type GroupTrackerLink = typeof GroupTrackerLink.Type;

/** Group metadata. A null parent places the group at the root of its home project. */
export const Group = Schema.Struct({
  id: GroupId,
  name: TrimmedNonEmptyString,
  parentId: Schema.NullOr(GroupId),
  homeProject: ScopedProjectRef,
  kind: GroupKind,
  order: NonNegativeInt,
  notes: GroupNotes,
  notesEditedAt: Schema.NullOr(IsoDateTime),
  status: Schema.NullOr(GroupStatus),
  statusChangedAt: Schema.NullOr(IsoDateTime),
  leadThread: Schema.NullOr(ScopedThreadRef),
  briefRef: Schema.NullOr(BriefRef),
  trackerLinks: Schema.Array(GroupTrackerLink),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type Group = typeof Group.Type;

/** Attribution comes from the authenticated transport or the parent of an inherited membership. */
export const GroupMembershipActor = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("user") }),
  Schema.Struct({ kind: Schema.Literal("thread"), ...ScopedThreadRef.fields }),
]);
export type GroupMembershipActor = typeof GroupMembershipActor.Type;

/** One independently ordered appearance of a thread in a group. */
export const GroupMembership = Schema.Struct({
  id: GroupMembershipId,
  groupId: GroupId,
  thread: ScopedThreadRef,
  order: NonNegativeInt,
  addedBy: GroupMembershipActor,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type GroupMembership = typeof GroupMembership.Type;

/** Subscribe for a complete snapshot and subsequent replacements, scoped to one environment. */
export const GroupProjection = Schema.Struct({
  sequence: NonNegativeInt,
  groups: Schema.Array(Group),
  memberships: Schema.Array(GroupMembership),
});
export type GroupProjection = typeof GroupProjection.Type;

/** Start a new thread in the group and optionally inherit the initiating thread's other groups. */
export const GroupThreadSource = Schema.Struct({
  groupId: GroupId,
  parentThreadId: Schema.optionalKey(ThreadId),
});
export type GroupThreadSource = typeof GroupThreadSource.Type;

const GroupTarget = { groupId: GroupId };
const MembershipTarget = { ...GroupTarget, threadId: ThreadId };
const OptionalPosition = { order: Schema.optionalKey(NonNegativeInt) };

/** Positions are zero-based insertion indices. An omitted position appends to the destination. */
export const GroupCommand = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("group.create"),
    ...GroupTarget,
    homeProjectId: ProjectId,
    name: TrimmedNonEmptyString,
    parentId: Schema.optionalKey(Schema.NullOr(GroupId)),
    kind: Schema.optionalKey(GroupKind),
    ...OptionalPosition,
  }),
  Schema.Struct({
    type: Schema.Literal("group.rename"),
    ...GroupTarget,
    name: TrimmedNonEmptyString,
  }),
  Schema.Struct({ type: Schema.Literal("group.set-notes"), ...GroupTarget, notes: GroupNotes }),
  Schema.Struct({ type: Schema.Literal("group.set-kind"), ...GroupTarget, kind: GroupKind }),
  Schema.Struct({ type: Schema.Literal("group.set-status"), ...GroupTarget, status: GroupStatus }),
  Schema.Struct({
    type: Schema.Literal("group.set-lead"),
    ...GroupTarget,
    threadId: Schema.NullOr(ThreadId),
  }),
  Schema.Struct({
    type: Schema.Literal("group.set-brief-ref"),
    ...GroupTarget,
    briefRef: Schema.NullOr(BriefRef),
  }),
  Schema.Struct({
    type: Schema.Literal("group.add-tracker-link"),
    ...GroupTarget,
    link: Schema.Struct({ id: GroupTrackerLinkId, ...TrackerLinkFields }),
  }),
  Schema.Struct({
    type: Schema.Literal("group.remove-tracker-link"),
    ...GroupTarget,
    linkId: GroupTrackerLinkId,
  }),
  Schema.Struct({
    type: Schema.Literal("group.move"),
    ...GroupTarget,
    parentId: Schema.NullOr(GroupId),
    order: NonNegativeInt,
  }),
  Schema.Struct({ type: Schema.Literal("group.delete"), ...GroupTarget }),
  Schema.Struct({
    type: Schema.Literal("membership.add"),
    ...MembershipTarget,
    ...OptionalPosition,
  }),
  Schema.Struct({ type: Schema.Literal("membership.remove"), ...MembershipTarget }),
  Schema.Struct({
    type: Schema.Literal("membership.move"),
    ...MembershipTarget,
    toGroupId: GroupId,
    ...OptionalPosition,
  }),
  Schema.Struct({
    type: Schema.Literal("membership.reorder"),
    ...MembershipTarget,
    order: NonNegativeInt,
  }),
]);
export type GroupCommand = typeof GroupCommand.Type;

/** Execute the supplied operations in order and commit the batch as a unit. */
export const GroupDispatchInput = Schema.Struct({
  commandId: CommandId,
  commands: Schema.Array(GroupCommand).check(Schema.isNonEmpty()),
});
export type GroupDispatchInput = typeof GroupDispatchInput.Type;

/** Import one browser's legacy groups. The ordered thread ids must target this environment. */
export const GroupImportInput = Schema.Struct({
  commandId: CommandId,
  groups: Schema.Array(
    Schema.Struct({
      groupId: GroupId,
      name: TrimmedNonEmptyString,
      threadIds: Schema.Array(ThreadId),
      /** Used if the group has no surviving threads in an existing project. */
      fallbackProjectId: Schema.optionalKey(ProjectId),
    }),
  ),
});
export type GroupImportInput = typeof GroupImportInput.Type;

/** The projection sequence reached by this command, including idempotent retries. */
export const GroupCommandResult = Schema.Struct({ sequence: NonNegativeInt });
export type GroupCommandResult = typeof GroupCommandResult.Type;

export class GroupError extends Schema.TaggedError<GroupError>()("GroupError", {
  reason: Schema.Literals([
    "group-not-found",
    "project-not-found",
    "thread-not-found",
    "group-exists",
    "link-exists",
    "membership-not-found",
    "lead-must-be-member",
    "cycle",
    "status-requires-initiative",
    "command-id-conflict",
    "storage",
  ]),
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message(): string {
    switch (this.reason) {
      case "group-not-found":
        return "The group no longer exists in this environment.";
      case "project-not-found":
        return "The home project does not exist in this environment.";
      case "thread-not-found":
        return "The thread no longer exists in this environment.";
      case "group-exists":
        return "A group already has this id.";
      case "link-exists":
        return "A tracker link already has this id.";
      case "membership-not-found":
        return "The thread is no longer in this group.";
      case "lead-must-be-member":
        return "Add the thread to the group before setting it as lead.";
      case "cycle":
        return "A group cannot move inside itself or one of its descendants.";
      case "status-requires-initiative":
        return "Set the group kind to initiative before changing its status.";
      case "command-id-conflict":
        return "This command id has already been used for a different group change.";
      case "storage":
        return "The group data could not be saved or read.";
    }
  }
}
