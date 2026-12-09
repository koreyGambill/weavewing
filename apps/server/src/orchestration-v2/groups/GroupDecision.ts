import {
  GroupError,
  MAX_GROUP_TRACKER_LINKS,
  type EnvironmentId,
  type Group,
  type GroupCommand,
  type GroupId,
  type GroupMembership,
  type GroupMembershipActor,
  type GroupMembershipRelation,
  type GroupProjection,
  type ProjectId,
  type ScopedThreadRef,
  type ThreadId,
} from "@weave/contracts";

function groupsInOrder<A extends { readonly id: string; readonly order: number }>(
  records: Iterable<A>,
): A[] {
  return Array.from(records).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}

const sameThread = (left: ScopedThreadRef | null, right: ScopedThreadRef) =>
  left?.threadId === right.threadId && left.environmentId === right.environmentId;

type MembershipId = GroupMembership["id"];

export class GroupDecision {
  private readonly groups: Map<GroupId, Group>;
  private readonly memberships: Map<MembershipId, GroupMembership>;

  private readonly now: string;

  constructor(projection: GroupProjection, now: string) {
    this.now = now;
    this.groups = new Map(projection.groups.map((group) => [group.id, group]));
    this.memberships = new Map(
      projection.memberships.map((membership) => [membership.id, membership]),
    );
  }

  snapshot() {
    return {
      groups: [...this.groups.values()],
      memberships: [...this.memberships.values()],
    };
  }

  private siblings(group: Group) {
    return groupsInOrder(
      [...this.groups.values()].filter(
        (sibling) =>
          sibling.id !== group.id &&
          sibling.parentId === group.parentId &&
          (group.parentId !== null ||
            (sibling.homeProject.projectId === group.homeProject.projectId &&
              sibling.homeProject.environmentId === group.homeProject.environmentId)),
      ),
    );
  }

  private placeGroups(groups: ReadonlyArray<Group>) {
    groups.forEach((group, order) => {
      if (group.order !== order || this.groups.get(group.id) !== group) {
        this.groups.set(group.id, { ...group, order, updatedAt: this.now });
      }
    });
  }

  private kindPatch(kind: Group["kind"]): Pick<Group, "kind" | "status" | "statusChangedAt"> {
    return {
      kind,
      status: kind === "initiative" ? "active" : null,
      statusChangedAt: kind === "initiative" ? this.now : null,
    };
  }

  private childrenOf(groupId: GroupId) {
    return groupsInOrder([...this.groups.values()].filter((group) => group.parentId === groupId));
  }

  private goalParent(parentId: GroupId | null) {
    return parentId !== null && this.groups.get(parentId)?.kind === "initiative";
  }

  private members(groupId: GroupId) {
    return groupsInOrder(
      [...this.memberships.values()].filter((member) => member.groupId === groupId),
    );
  }

  private placeMembers(groupId: GroupId, member?: GroupMembership, order?: number) {
    const members = this.members(groupId).filter((other) => other.id !== member?.id);
    if (member !== undefined) members.splice(order ?? members.length, 0, member);
    members.forEach((value, index) => {
      if (value.order !== index || this.memberships.get(value.id) !== value) {
        this.memberships.set(value.id, { ...value, order: index, updatedAt: this.now });
      }
    });
  }

  addMember(
    groupId: GroupId,
    thread: ScopedThreadRef,
    id: MembershipId,
    addedBy: GroupMembershipActor,
    order?: number,
    relation: GroupMembershipRelation = "member",
  ) {
    if (this.members(groupId).some((member) => sameThread(member.thread, thread))) return;
    this.placeMembers(
      groupId,
      {
        id,
        groupId,
        thread,
        relation,
        order: 0,
        addedBy,
        createdAt: this.now,
        updatedAt: this.now,
      },
      order,
    );
  }

  private removeMember(group: Group, member: GroupMembership) {
    this.memberships.delete(member.id);
    this.placeMembers(group.id);
    if (sameThread(group.leadThread, member.thread)) {
      this.groups.set(group.id, { ...group, leadThread: null, updatedAt: this.now });
    }
  }

  removeThread(thread: ScopedThreadRef) {
    for (const member of this.memberships.values()) {
      const group = this.groups.get(member.groupId);
      if (group !== undefined && sameThread(member.thread, thread))
        this.removeMember(group, member);
    }
  }

  private authorizeAgentChange(command: GroupCommand, actor: GroupMembershipActor) {
    if (actor.kind !== "thread") return;
    const group = this.groups.get(command.groupId);
    let initiative: Group | undefined;
    if (command.type === "group.create" && command.kind === "goal" && command.parentId != null) {
      initiative = this.groups.get(command.parentId);
    } else if (
      command.type === "group.rename" ||
      command.type === "group.set-status" ||
      command.type === "group.set-notes"
    ) {
      if (group?.kind !== "goal") return new GroupError({ reason: "goal-required" });
      if (group.parentId !== null) initiative = this.groups.get(group.parentId);
    } else if (group?.kind === "initiative" && command.type === "group.set-lead") {
      if (group.leadThread === null && command.threadId === actor.threadId) return;
      initiative = group;
    } else if (
      group?.kind === "initiative" &&
      command.type === "membership.remove" &&
      group.leadThread?.threadId === command.threadId
    ) {
      initiative = group;
    } else return;

    if (initiative?.kind !== "initiative" || !sameThread(initiative.leadThread, actor)) {
      return new GroupError({ reason: "initiative-lead-required" });
    }
  }

  apply(
    command: GroupCommand,
    context: {
      readonly environmentId: EnvironmentId;
      readonly actor: GroupMembershipActor;
      readonly projects: ReadonlySet<ProjectId>;
      readonly threads: ReadonlySet<ThreadId>;
      readonly topLevelThreads: ReadonlySet<ThreadId>;
      readonly membershipId: MembershipId | undefined;
    },
  ): GroupError | undefined {
    const denied = this.authorizeAgentChange(command, context.actor);
    if (denied !== undefined) return denied;
    const current = this.groups.get(command.groupId);
    if (command.type === "group.create") {
      if (current !== undefined) return new GroupError({ reason: "group-exists" });
      const parentId = command.parentId ?? null;
      if (parentId !== null && !this.groups.has(parentId))
        return new GroupError({ reason: "group-not-found" });
      const kind = command.kind ?? "group";
      if (kind === "goal" && !this.goalParent(parentId)) {
        return new GroupError({ reason: "goal-requires-initiative" });
      }
      const projectId =
        command.homeProjectId ??
        (kind === "goal" && parentId !== null
          ? this.groups.get(parentId)?.homeProject.projectId
          : undefined);
      if (
        projectId === undefined ||
        (command.homeProjectId !== undefined && !context.projects.has(projectId))
      ) {
        return new GroupError({ reason: "project-not-found" });
      }
      const group: Group = {
        id: command.groupId,
        name: command.name,
        homeProject: { environmentId: context.environmentId, projectId },
        parentId,
        ...this.kindPatch(kind),
        order: 0,
        notes: "",
        notesEditedAt: null,
        leadThread: null,
        briefRef: null,
        trackerLinks: [],
        createdAt: this.now,
        updatedAt: this.now,
      };
      const siblings = this.siblings(group);
      siblings.splice(command.order ?? siblings.length, 0, group);
      this.placeGroups(siblings);
      return;
    }
    if (current === undefined) return new GroupError({ reason: "group-not-found" });

    const update = (patch: Partial<Group>) => {
      this.groups.set(current.id, { ...current, ...patch, updatedAt: this.now });
    };
    const memberFor = (groupId: GroupId, thread: ScopedThreadRef) =>
      this.members(groupId).find((member) => sameThread(member.thread, thread));

    switch (command.type) {
      case "group.rename":
        if (current.name !== command.name) update({ name: command.name });
        break;
      case "group.set-notes":
        if (current.notes !== command.notes)
          update({ notes: command.notes, notesEditedAt: this.now });
        break;
      case "group.set-kind":
        if (command.kind === "goal" && !this.goalParent(current.parentId)) {
          return new GroupError({ reason: "goal-requires-initiative" });
        }
        if (
          current.kind === "initiative" &&
          command.kind !== "initiative" &&
          this.childrenOf(current.id).some((child) => child.kind === "goal")
        ) {
          return new GroupError({ reason: "goal-requires-initiative" });
        }
        if (
          command.kind === "initiative" &&
          current.leadThread !== null &&
          !context.topLevelThreads.has(current.leadThread.threadId)
        )
          return new GroupError({ reason: "lead-must-be-top-level" });
        if (current.kind !== command.kind) {
          update({
            ...this.kindPatch(command.kind),
            ...(command.kind === "goal" ? { leadThread: null } : {}),
          });
        }
        break;
      case "group.set-status": {
        const status = command.status;
        const valid =
          current.kind === "initiative"
            ? status === "active" || status === "paused" || status === "done"
            : current.kind === "goal" &&
              (status === null || status === "done" || status === "dropped");
        if (!valid) return new GroupError({ reason: "invalid-status" });
        if (current.status !== status) update({ status, statusChangedAt: this.now });
        break;
      }
      case "group.set-lead": {
        if (current.kind === "goal") return new GroupError({ reason: "goal-uses-initiative-lead" });
        if (command.threadId === null) {
          if (current.leadThread !== null) update({ leadThread: null });
          break;
        }
        if (current.kind === "initiative" && !context.topLevelThreads.has(command.threadId)) {
          return new GroupError({ reason: "lead-must-be-top-level" });
        }
        const thread = { environmentId: context.environmentId, threadId: command.threadId };
        if (memberFor(current.id, thread) === undefined)
          return new GroupError({ reason: "lead-must-be-member" });
        if (!sameThread(current.leadThread, thread)) update({ leadThread: thread });
        break;
      }
      case "group.set-brief-ref":
        if (current.briefRef !== command.briefRef) update({ briefRef: command.briefRef });
        break;
      case "group.add-tracker-link":
        if (current.trackerLinks.length >= MAX_GROUP_TRACKER_LINKS) {
          return new GroupError({ reason: "tracker-link-limit" });
        }
        if (
          [...this.groups.values()].some((group) =>
            group.trackerLinks.some((link) => link.id === command.link.id),
          )
        ) {
          return new GroupError({ reason: "link-exists" });
        }
        update({
          trackerLinks: [
            ...current.trackerLinks,
            { ...command.link, createdAt: this.now, updatedAt: this.now },
          ],
        });
        break;
      case "group.remove-tracker-link":
        if (current.trackerLinks.some((link) => link.id === command.linkId)) {
          update({
            trackerLinks: current.trackerLinks.filter((link) => link.id !== command.linkId),
          });
        }
        break;
      case "group.move": {
        if (command.parentId !== null && !this.groups.has(command.parentId)) {
          return new GroupError({ reason: "group-not-found" });
        }
        if (current.kind === "goal" && !this.goalParent(command.parentId)) {
          return new GroupError({ reason: "goal-requires-initiative" });
        }
        for (
          let parent = command.parentId;
          parent !== null;
          parent = this.groups.get(parent)?.parentId ?? null
        ) {
          if (parent === current.id) return new GroupError({ reason: "cycle" });
        }
        if (current.parentId !== command.parentId) this.placeGroups(this.siblings(current));
        const moved =
          current.parentId === command.parentId
            ? current
            : { ...current, parentId: command.parentId };
        const siblings = this.siblings(moved);
        siblings.splice(command.order, 0, moved);
        this.placeGroups(siblings);
        break;
      }
      case "group.delete": {
        const children = this.childrenOf(current.id);
        this.groups.delete(current.id);
        for (const member of this.members(current.id)) this.memberships.delete(member.id);
        this.placeGroups(this.siblings(current));
        let nextOrder = current.order;
        for (const child of children) {
          const promoted = {
            ...child,
            parentId: current.parentId,
            ...(child.kind === "goal" && !this.goalParent(current.parentId)
              ? this.kindPatch("group")
              : {}),
          };
          const siblings = this.siblings(promoted);
          const sameContainer =
            current.parentId !== null ||
            (child.homeProject.projectId === current.homeProject.projectId &&
              child.homeProject.environmentId === current.homeProject.environmentId);
          siblings.splice(sameContainer ? nextOrder++ : siblings.length, 0, promoted);
          this.placeGroups(siblings);
        }
        break;
      }
      case "membership.add":
      case "membership.remove":
      case "membership.move":
      case "membership.set-relation":
      case "membership.reorder": {
        const thread = { environmentId: context.environmentId, threadId: command.threadId };
        const member = memberFor(current.id, thread);
        if (command.type === "membership.add") {
          if (!context.threads.has(thread.threadId))
            return new GroupError({ reason: "thread-not-found" });
          this.addMember(
            current.id,
            thread,
            context.membershipId!,
            context.actor,
            command.order,
            command.relation,
          );
          break;
        }
        if (command.type === "membership.remove") {
          if (member !== undefined) this.removeMember(current, member);
          break;
        }
        if (member === undefined) return new GroupError({ reason: "membership-not-found" });
        if (command.type === "membership.set-relation") {
          if (member.relation !== command.relation) {
            this.memberships.set(member.id, {
              ...member,
              relation: command.relation,
              updatedAt: this.now,
            });
          }
          break;
        }
        if (command.type === "membership.reorder" || command.toGroupId === current.id) {
          this.placeMembers(current.id, member, command.order ?? member.order);
          break;
        }
        const destination = this.groups.get(command.toGroupId);
        if (destination === undefined) return new GroupError({ reason: "group-not-found" });
        const existing = memberFor(destination.id, thread);
        this.removeMember(current, member);
        if (existing === undefined)
          this.placeMembers(destination.id, { ...member, groupId: destination.id }, command.order);
        else if (command.order !== undefined)
          this.placeMembers(destination.id, existing, command.order);
        break;
      }
    }
  }
}
