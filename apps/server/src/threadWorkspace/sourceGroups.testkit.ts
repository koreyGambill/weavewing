import {
  EnvironmentId,
  GroupId,
  GroupMembershipId,
  ProjectId,
  type Group,
  type GroupProjection,
  type ScopedThreadRef,
} from "@weave/contracts";

export const sourceGroupFixture = (source: ScopedThreadRef) => {
  const at = "2026-01-01T00:00:00.000Z";
  const group = (number: number, name: string, fields: Partial<Group> = {}): Group => ({
    id: GroupId.make(`00000000-0000-4000-8000-${String(number).padStart(12, "0")}`),
    name,
    kind: "goal",
    parentId: null,
    homeProject: { environmentId: source.environmentId, projectId: ProjectId.make("example") },
    order: 0,
    notes: "",
    notesEditedAt: null,
    status: null,
    statusChangedAt: null,
    leadThread: null,
    briefRef: null,
    trackerLinks: [],
    createdAt: at,
    updatedAt: at,
    ...fields,
  });
  const initiative = group(1, "Source initiative", { kind: "initiative", leadThread: source });
  const paused = group(2, "Private paused ancestor", { status: "paused" });
  const child = group(3, "Watched child", { parentId: paused.id });
  const closed = group(4, "Closed goal", { status: "done" });
  const otherThread = { ...source, environmentId: EnvironmentId.make("other-environment") };
  const foreign = group(5, "Private foreign initiative", {
    leadThread: otherThread,
    kind: "initiative",
  });
  const snapshot: GroupProjection = {
    sequence: 1,
    groups: [initiative, paused, child, closed, foreign],
    memberships: [
      {
        id: GroupMembershipId.make("00000000-0000-4000-8000-000000000001"),
        groupId: child.id,
        thread: source,
        relation: "watches",
        order: 0,
        addedBy: { kind: "user" },
        createdAt: at,
        updatedAt: at,
      },
      {
        id: GroupMembershipId.make("00000000-0000-4000-8000-000000000002"),
        groupId: closed.id,
        thread: source,
        relation: "member",
        order: 0,
        addedBy: { kind: "user" },
        createdAt: at,
        updatedAt: at,
      },
      {
        id: GroupMembershipId.make("00000000-0000-4000-8000-000000000003"),
        groupId: foreign.id,
        thread: otherThread,
        relation: "member",
        order: 0,
        addedBy: { kind: "user" },
        createdAt: at,
        updatedAt: at,
      },
    ],
  };
  return { snapshot, initiative, child, closed, missing: group(6, "Missing").id };
};
