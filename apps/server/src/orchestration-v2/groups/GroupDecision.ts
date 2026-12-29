import * as NodeUtil from "node:util";

import {
  GoalStatus,
  goalStatusNeedsReason,
  goalStatusTakesReason,
  GroupError,
  MAX_GOAL_DECISIONS,
  MAX_GOAL_CHECKS,
  type GoalCheck,
  GoalCheckInput,
  MAX_GROUP_DOCUMENT_LINKS,
  MAX_GROUP_TRACKER_LINKS,
  type EnvironmentId,
  type GoalDecision,
  type GoalDecisionId,
  type GoalWatch,
  type Group,
  type GroupCommand,
  type GroupDocumentSource,
  type GroupId,
  type GroupMembership,
  type GroupMembershipActor,
  type GroupMembershipRelation,
  type GroupProjection,
  type ProfileId,
  type ProjectId,
  type ScopedThreadRef,
  type ThreadId,
} from "@weave/contracts";

import * as Schema from "effect/Schema";
import { checkingAfterStatus } from "./keepChecking.ts";
import { isSameTicket } from "./ticketReminder.ts";
import { exceededDispatchModeLimit, type DispatchModes } from "../DispatchModeLimit.ts";

const isGoalStatus = Schema.is(GoalStatus);
const isGoalCheckInput = Schema.is(GoalCheckInput);

function groupsInOrder<A extends { readonly id: string; readonly order: number }>(
  records: Iterable<A>,
): A[] {
  return Array.from(records).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}

const sameThread = (left: ScopedThreadRef | null, right: ScopedThreadRef) =>
  left?.threadId === right.threadId && left.environmentId === right.environmentId;

const sameDocumentSource = (left: GroupDocumentSource, right: GroupDocumentSource) =>
  left.kind === "project"
    ? right.kind === "project" &&
      left.environmentId === right.environmentId &&
      left.projectId === right.projectId &&
      left.path === right.path
    : left.kind === "external-reference"
      ? right.kind === left.kind && left.id === right.id
      : right.kind === "artifact" && sameThread(left.thread, right.thread) && left.id === right.id;

type MembershipId = GroupMembership["id"];

const sameWatch = (current: GoalWatch | undefined, next: GoalWatch) =>
  NodeUtil.isDeepStrictEqual(current, { ...next, id: current?.id });

/** How a blocked goal's wait ended. A lost wait leaves the goal blocked. */
export type WaitOutcome = { readonly goal: Group } & (
  | { readonly kind: "reported" }
  | { readonly kind: "done" | "dropped" | "deleted"; readonly awaited: Group }
);

/** What a thread may reorganize, read with the groups it changes. */
export interface GroupThreadAccess extends DispatchModes {
  readonly linked: boolean;
  readonly delegated: boolean;
}

/** A lead whose modes are not in this database counts as unrestricted. */
const UNKNOWN_LEAD: DispatchModes = { runtimeMode: "full-access", interactionMode: "default" };

export const reorganizesGroups = (command: GroupCommand, current: Group | undefined) =>
  command.type === "group.move" ||
  ((command.type === "group.rename" ||
    command.type === "group.set-status" ||
    command.type === "group.set-notes") &&
    current !== undefined &&
    current.kind !== "goal");

/** Removing the lead's membership clears the lead too. */
export const changesLead = (command: GroupCommand, current: Group | undefined) =>
  current !== undefined &&
  current.kind !== "goal" &&
  (command.type === "group.set-lead" ||
    ((command.type === "membership.remove" || command.type === "membership.move") &&
      current.leadThread?.threadId === command.threadId));

const PROGRAM_COMMANDS: ReadonlySet<GroupCommand["type"]> = new Set([
  "membership.add",
  "membership.set-relation",
  "membership.remove",
]);
/** An outside program has no thread to check its reach by, so it gets only what is listed. */
export const refusesProgram = (
  actor: GroupMembershipActor,
  commands: ReadonlyArray<GroupCommand>,
) => actor.kind === "system" && !commands.every(({ type }) => PROGRAM_COMMANDS.has(type));

const withoutHome = ({ homeProfileId: _home, ...group }: Group): Group => group;

/** Only what is at the top level names its profile. */
const placedIn = (parentId: GroupId | null, homeProfileId: ProfileId | undefined) => ({
  parentId,
  ...(parentId !== null || homeProfileId === undefined ? {} : { homeProfileId }),
});

export class GroupDecision {
  private readonly groups: Map<GroupId, Group>;
  private readonly memberships: Map<MembershipId, GroupMembership>;
  private readonly committed: ReadonlyMap<GroupId, Group>;

  private readonly decisionChanges = new Map<GroupId, Map<GoalDecisionId, GoalDecision>>();
  private readonly checkChanges = new Map<GroupId, Set<GoalCheck>>();
  private readonly reportedWaits = new Map<GroupId, Group>();
  private readonly now: string;

  constructor(projection: GroupProjection, now: string) {
    this.now = now;
    this.groups = new Map(projection.groups.map((group) => [group.id, group]));
    this.committed = new Map(this.groups);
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

  /** History stores the final snapshot, so every revision in the batch must survive to commit. */
  validateDecisionChanges(): GroupError | undefined {
    for (const [groupId, changes] of this.checkChanges) {
      const goal = this.groups.get(groupId);
      for (const revision of changes) {
        if (!goal?.checks?.includes(revision)) return new GroupError({ reason: "check-conflict" });
      }
    }
    for (const [groupId, changes] of this.decisionChanges) {
      const decisions = this.groups.get(groupId)?.decisions;
      for (const revision of changes.values()) {
        if (!decisions?.includes(revision)) return new GroupError({ reason: "decision-conflict" });
      }
    }
  }

  /**
   * Ends the waits this batch settled and says how. Goals keep waiting for a dropped goal, which
   * can still be reopened and finished; a deleted one is forgotten.
   */
  settleWaits(): ReadonlyArray<WaitOutcome> {
    const outcomes: WaitOutcome[] = [];
    for (const [id, goal] of this.reportedWaits)
      if (this.groups.get(id)?.status === "active") outcomes.push({ kind: "reported", goal });
    for (const goal of this.groups.values()) {
      if (goal.waitsForGoalId === undefined) continue;
      const awaited = this.groups.get(goal.waitsForGoalId);
      const previous = this.committed.get(goal.waitsForGoalId);
      if (awaited?.kind !== "goal") {
        const { waitsForGoalId: _waitsForGoalId, ...rest } = goal;
        this.groups.set(goal.id, { ...rest, updatedAt: this.now });
        if (previous !== undefined) outcomes.push({ kind: "deleted", goal, awaited: previous });
      } else if (awaited.status === "done") {
        this.put(goal, { status: "active", statusChangedAt: this.now });
        outcomes.push({ kind: "done", goal, awaited });
      } else if (awaited.status === "dropped" && previous?.status !== "dropped") {
        outcomes.push({ kind: "dropped", goal, awaited });
      }
    }
    return outcomes;
  }

  private waitFailure(goalId: GroupId, awaitedId: GroupId): GroupError | undefined {
    const awaited = this.groups.get(awaitedId);
    if (awaited?.kind !== "goal" || awaited.status === "done" || awaited.status === "dropped")
      return new GroupError({ reason: "invalid-wait" });
    for (let id: GroupId | undefined = awaitedId; id; id = this.groups.get(id)?.waitsForGoalId)
      if (id === goalId) return new GroupError({ reason: "wait-cycle" });
  }

  private siblings(group: Group) {
    return groupsInOrder(
      [...this.groups.values()].filter(
        (sibling) =>
          sibling.id !== group.id &&
          sibling.parentId === group.parentId &&
          (group.parentId !== null ||
            (sibling.homeProject.projectId === group.homeProject.projectId &&
              sibling.homeProject.environmentId === group.homeProject.environmentId &&
              sibling.homeProfileId === group.homeProfileId)),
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

  /** Applies the patch and retains goal-only fields when the resulting kind and status allow them. */
  private put(current: Group, patch: Partial<Group>) {
    const {
      statusReason,
      waitsForGoalId,
      waitId,
      decisions,
      checks,
      sourceCheckSnapshots,
      documentLinks,
      keepChecking,
      ...next
    } = { ...current, ...patch, updatedAt: this.now };
    const metadata = {
      ...next,
      ...(next.kind === "goal" && decisions !== undefined ? { decisions } : {}),
      ...(next.kind === "goal" && checks !== undefined ? { checks } : {}),
      ...(next.kind === "goal" && sourceCheckSnapshots !== undefined
        ? { sourceCheckSnapshots }
        : {}),
      ...(next.kind !== "group" && documentLinks !== undefined ? { documentLinks } : {}),
      ...(next.kind === "goal" && waitId !== undefined ? { waitId } : {}),
      ...(next.kind === "goal" && next.status === "blocked" && waitsForGoalId !== undefined
        ? { waitsForGoalId }
        : {}),
      ...(next.kind === "goal" && next.status !== "dropped" && keepChecking !== undefined
        ? { keepChecking }
        : {}),
    };
    this.groups.set(
      current.id,
      statusReason !== undefined && goalStatusTakesReason(next.status) && next.kind === "goal"
        ? { ...metadata, statusReason }
        : metadata,
    );
  }

  private childrenOf(groupId: GroupId) {
    return groupsInOrder([...this.groups.values()].filter((group) => group.parentId === groupId));
  }

  private initiativeOf(groupId: GroupId | null) {
    for (let group = groupId === null ? undefined : this.groups.get(groupId); group;) {
      if (group.kind === "initiative") return group.id;
      group = group.parentId === null ? undefined : this.groups.get(group.parentId);
    }
    return null;
  }

  /** A goal sits under an initiative, or under a goal of the same initiative when moved. */
  private goalParent(parentId: GroupId | null, goalId?: GroupId) {
    const parent = parentId === null ? undefined : this.groups.get(parentId);
    if (parent?.kind === "initiative") return true;
    if (parent?.kind !== "goal") return false;
    return goalId === undefined || this.initiativeOf(goalId) === this.initiativeOf(parent.id);
  }

  private goalSubtree(group: Group): Group[] {
    return [
      group,
      ...this.childrenOf(group.id)
        .filter((child) => child.kind === "goal")
        .flatMap((child) => this.goalSubtree(child)),
    ];
  }

  /** The group with everything it sits in, whose leads its place concerns. */
  private withAncestors(groupId: GroupId | null): Group[] {
    const group = groupId === null ? undefined : this.groups.get(groupId);
    return group === undefined ? [] : [group, ...this.withAncestors(group.parentId)];
  }

  private subtree(group: Group): Group[] {
    return [group, ...this.childrenOf(group.id).flatMap((child) => this.subtree(child))];
  }

  /** Agents reorganize only within their own reach; the user is not limited. */
  private refuseReorganizing(
    command: GroupCommand,
    current: Group,
    environmentId: EnvironmentId,
    threadAccess: ReadonlyMap<ThreadId, GroupThreadAccess>,
    caller: ThreadId,
  ): GroupError | undefined {
    const access = threadAccess.get(caller);
    if (access === undefined) return new GroupError({ reason: "thread-not-found" });
    if (access.linked) return new GroupError({ reason: "reorganize-linked" });
    if (access.delegated) return new GroupError({ reason: "reorganize-delegated" });
    const parentId = command.type === "group.move" ? command.parentId : null;
    const parent = parentId === null ? undefined : this.groups.get(parentId);
    if (current.kind !== "goal" && parent !== undefined && parent.kind !== "group")
      return new GroupError({ reason: "group-parent-required" });
    const above = [
      ...this.subtree(current),
      ...this.withAncestors(current.parentId),
      ...this.withAncestors(parentId),
    ].some(
      ({ kind, leadThread }) =>
        kind === "initiative" && this.leadIsAbove(access, leadThread, environmentId, threadAccess),
    );
    if (above) return new GroupError({ reason: "reorganize-above-caller" });
  }

  /** A goal, and a folder in a folder, belong to the profile of what they are in. */
  private homeOf(group: Group) {
    return this.withAncestors(group.id).at(-1)?.homeProfileId;
  }

  private leadIsAbove(
    access: GroupThreadAccess,
    leadThread: ScopedThreadRef | null,
    environmentId: EnvironmentId,
    threadAccess: ReadonlyMap<ThreadId, GroupThreadAccess>,
  ) {
    if (leadThread === null) return false;
    const lead =
      leadThread.environmentId === environmentId
        ? threadAccess.get(leadThread.threadId)
        : undefined;
    return exceededDispatchModeLimit(access, lead ?? UNKNOWN_LEAD) !== undefined;
  }

  /**
   * A lead may always step down. Otherwise, as when naming a successor, a change needs a caller
   * that is not a delegated helper and has modes at least as broad as the lead's.
   */
  private refuseLeadChange(
    command: GroupCommand,
    current: Group,
    environmentId: EnvironmentId,
    threadAccess: ReadonlyMap<ThreadId, GroupThreadAccess>,
    caller: ScopedThreadRef,
  ): GroupError | undefined {
    const steppingDown = command.type !== "group.set-lead" || command.threadId === null;
    if (steppingDown && sameThread(current.leadThread, caller)) return;
    const access = threadAccess.get(caller.threadId);
    if (access === undefined) return new GroupError({ reason: "thread-not-found" });
    if (access.delegated) return new GroupError({ reason: "reorganize-delegated" });
    if (this.leadIsAbove(access, current.leadThread, environmentId, threadAccess))
      return new GroupError({ reason: "reorganize-above-caller" });
  }

  /** Only the user or a thread can vouch for a goal. */
  private confirmation(by: GroupMembershipActor): Pick<Group, "confirmed"> {
    return by.kind === "system" ? {} : { confirmed: { at: this.now, by } };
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
    watch?: GoalWatch,
  ) {
    const existing = this.members(groupId).find((member) => sameThread(member.thread, thread));
    if (existing !== undefined) {
      if (watch !== undefined && !sameWatch(existing.watch, watch))
        this.memberships.set(existing.id, { ...existing, watch, updatedAt: this.now });
      return;
    }
    this.placeMembers(
      groupId,
      {
        id,
        groupId,
        thread,
        relation,
        ...(watch === undefined ? {} : { watch }),
        order: 0,
        addedBy,
        createdAt: this.now,
        updatedAt: this.now,
      },
      order,
    );
  }

  /** Makes a member thread the lead of an initiative that has none. */
  leadIfNone(groupId: GroupId, thread: ScopedThreadRef) {
    const group = this.groups.get(groupId);
    if (group?.kind !== "initiative" || group.leadThread !== null) return;
    if (!this.members(groupId).some((member) => sameThread(member.thread, thread))) return;
    this.groups.set(groupId, { ...group, leadThread: thread, updatedAt: this.now });
  }

  private removeMember(group: Group, member: GroupMembership) {
    this.memberships.delete(member.id);
    this.placeMembers(group.id);
    if (sameThread(group.leadThread, member.thread)) {
      this.groups.set(group.id, { ...group, leadThread: null, updatedAt: this.now });
    }
  }

  /** Ends these watches, whoever holds them. A member stays a member. */
  endWatches(ids: ReadonlySet<string>) {
    for (const member of this.memberships.values()) {
      if (member.watch === undefined || !ids.has(member.watch.id)) continue;
      const group = this.groups.get(member.groupId);
      // Removing an arc's lead would leave the arc without one.
      if (
        member.relation === "watches" &&
        group !== undefined &&
        !sameThread(group.leadThread, member.thread)
      )
        this.removeMember(group, member);
      else {
        const { watch: _watch, ...rest } = member;
        this.memberships.set(member.id, { ...rest, updatedAt: this.now });
      }
    }
  }

  removeThread(thread: ScopedThreadRef) {
    for (const member of this.memberships.values()) {
      const group = this.groups.get(member.groupId);
      if (group !== undefined && sameThread(member.thread, thread))
        this.removeMember(group, member);
    }
  }

  apply(
    command: GroupCommand,
    context: {
      readonly environmentId: EnvironmentId;
      readonly actor: GroupMembershipActor;
      readonly projects: ReadonlySet<ProjectId>;
      readonly threads: ReadonlySet<ThreadId>;
      readonly threadProjects: ReadonlyMap<ThreadId, ProjectId>;
      readonly topLevelThreads: ReadonlySet<ThreadId>;
      /** The acting thread and initiative leads. Only a thread's reorganizing needs it. */
      readonly threadAccess: ReadonlyMap<ThreadId, GroupThreadAccess>;
      /** For the membership, watch or wait a command may add. */
      readonly freshId: MembershipId;
      /** Where a new arc or folder at the top level belongs. None for the first profile. */
      readonly homeProfileId?: ProfileId | undefined;
    },
  ): GroupError | undefined {
    const current = this.groups.get(command.groupId);
    if (command.type === "group.create") {
      if (current !== undefined) return new GroupError({ reason: "group-exists" });
      const parentId = command.parentId ?? null;
      if (parentId !== null && !this.groups.has(parentId))
        return new GroupError({ reason: "group-not-found" });
      const kind = command.kind ?? "group";
      if (
        kind === "group" &&
        context.actor.kind === "thread" &&
        context.threadAccess.get(context.actor.threadId)?.linked !== false
      )
        return new GroupError({ reason: "reorganize-linked" });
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
        ...placedIn(parentId, context.homeProfileId),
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
    if (context.actor.kind === "thread" && reorganizesGroups(command, current)) {
      const refusal = this.refuseReorganizing(
        command,
        current,
        context.environmentId,
        context.threadAccess,
        context.actor.threadId,
      );
      if (refusal !== undefined) return refusal;
    }
    if (context.actor.kind === "system" && changesLead(command, current))
      return new GroupError({ reason: "program-not-allowed" });
    // An agent creating an initiative names its lead in the same commit.
    if (
      context.actor.kind === "thread" &&
      this.committed.has(current.id) &&
      changesLead(command, current)
    ) {
      const refusal = this.refuseLeadChange(
        command,
        current,
        context.environmentId,
        context.threadAccess,
        context.actor,
      );
      if (refusal !== undefined) return refusal;
    }

    const update = (patch: Partial<Group>) => this.put(current, patch);
    const memberFor = (groupId: GroupId, thread: ScopedThreadRef) =>
      this.members(groupId).find((member) => sameThread(member.thread, thread));

    switch (command.type) {
      case "group.rename":
        if (current.name !== command.name) update({ name: command.name });
        break;
      case "group.set-notes":
        if (current.kind === "goal")
          update({
            notes: command.notes,
            ...(current.notes === command.notes ? {} : { notesEditedAt: this.now }),
            ...this.confirmation(context.actor),
          });
        else if (current.notes !== command.notes)
          update({ notes: command.notes, notesEditedAt: this.now });
        break;
      case "group.set-purpose": {
        if (current.kind !== "goal") return new GroupError({ reason: "goal-required" });
        const purpose = command.purpose.trim();
        if (purpose === (current.purpose ?? "")) break;
        const { purpose: _previous, ...goal } = current;
        this.put(purpose === "" ? goal : current, purpose === "" ? {} : { purpose });
        break;
      }
      case "group.set-plan": {
        if (current.kind !== "goal") return new GroupError({ reason: "goal-required" });
        const { phases } = command;
        if (new Set(phases.map(({ name }) => name.toLowerCase())).size < phases.length)
          return new GroupError({ reason: "plan-names" });
        const { plan: previous, ...goal } = current;
        const isUsers = context.actor.kind === "user" || command.decidedBy === "user";
        if (previous?.cleared && !isUsers) {
          if (phases.length === 0) break;
          return new GroupError({ reason: "plan-cleared" });
        }
        const by = command.decidedBy === undefined ? {} : { decidedBy: command.decidedBy };
        const plan = { at: this.now, phases, ...by };
        if (phases.length > 0) this.put(goal, { plan });
        // The user's word counts even when an agent emptied the plan a moment before.
        else if (isUsers) {
          if (!previous?.cleared) this.put(goal, { plan: { ...plan, cleared: true } });
        } else if (previous !== undefined) this.put(goal, {});
        break;
      }
      case "group.attach-document":
      case "group.set-document-loading":
      case "group.detach-document": {
        const { actor, environmentId } = context;
        const { homeProject } = current;
        const isMember = (thread: ScopedThreadRef) =>
          memberFor(current.id, thread)?.relation === "member" &&
          thread.environmentId === environmentId &&
          context.threadProjects.get(thread.threadId) === homeProject.projectId;
        if (
          current.kind === "group" ||
          homeProject.environmentId !== environmentId ||
          (actor.kind === "thread" && !isMember(actor))
        ) {
          return new GroupError({ reason: "document-link-scope" });
        }
        const links = current.documentLinks ?? [];
        const previous = links.find(({ id }) => id === command.linkId);
        if (command.type === "group.attach-document") {
          const { source } = command;
          if (
            source.kind !== "artifact"
              ? (source.kind === "external-reference" &&
                  (current.status === "done" || current.status === "dropped")) ||
                source.environmentId !== environmentId ||
                source.projectId !== homeProject.projectId ||
                !context.projects.has(source.projectId)
              : !isMember(source.thread) ||
                (actor.kind === "thread" && !sameThread(actor, source.thread))
          ) {
            return new GroupError({ reason: "document-link-scope" });
          }
          if (
            previous !== undefined ||
            links.some((link) => sameDocumentSource(link.source, source))
          )
            return new GroupError({ reason: "document-link-conflict" });
          if (links.length >= MAX_GROUP_DOCUMENT_LINKS)
            return new GroupError({ reason: "document-link-limit" });
        } else if (previous?.revision !== command.expectedRevision) {
          return new GroupError({ reason: "document-link-conflict" });
        }

        if (
          actor.kind === "thread" &&
          (previous?.userPinned ||
            previous?.userChoice !== undefined ||
            (command.type !== "group.detach-document" && command.userPinned !== undefined))
        ) {
          return new GroupError({ reason: "document-link-user-controlled" });
        }

        const revision = (current.documentLinkRevision ?? 0) + 1;
        if (command.type === "group.detach-document") {
          update({
            documentLinks: links.filter((link) => link !== previous),
            documentLinkRevision: revision,
          });
          break;
        }

        const loading = {
          choice: actor.kind === "user" ? (previous?.choice ?? command.choice) : command.choice,
          ...(actor.kind === "user"
            ? {
                userChoice: command.choice,
                userPinned: command.userPinned ?? previous?.userPinned ?? false,
              }
            : {}),
        };
        const link = {
          id: command.linkId,
          source: command.type === "group.attach-document" ? command.source : previous!.source,
          revision,
          attachmentRevision: previous?.attachmentRevision ?? previous?.revision ?? revision,
          ...loading,
        };
        update({
          documentLinks:
            previous === undefined
              ? [...links, link]
              : links.map((value) => (value === previous ? link : value)),
          documentLinkRevision: revision,
        });
        break;
      }
      case "group.record-check":
      case "group.withdraw-check": {
        if (current.kind !== "goal") return new GroupError({ reason: "goal-required" });
        const { actor, environmentId } = context;
        const checks = current.checks ?? [];
        const { checkId, expectedVersion } = command;
        const previous = checks.find(({ id }) => id === checkId);
        if (current.homeProject.environmentId !== environmentId)
          return new GroupError({ reason: "check-scope" });
        if (actor.kind === "thread") {
          let ancestor: Group | undefined = current;
          while (ancestor?.kind === "goal")
            ancestor = ancestor.parentId === null ? undefined : this.groups.get(ancestor.parentId);
          if (
            actor.environmentId !== environmentId ||
            !context.threads.has(actor.threadId) ||
            (memberFor(current.id, actor)?.relation !== "member" &&
              !sameThread(ancestor?.leadThread ?? null, actor))
          ) {
            return new GroupError({ reason: "check-scope" });
          }
        }
        if (expectedVersion !== (previous?.version ?? 0))
          return new GroupError({ reason: "check-conflict" });
        const withdrawn = command.type === "group.withdraw-check";
        const attempt = !withdrawn && command.check.attemptOutcome === "inconclusive";
        const report = withdrawn ? undefined : command.check.testReport;
        const priorReport = previous?.testReport;
        const attaching = report !== undefined && !NodeUtil.isDeepStrictEqual(report, priorReport);
        const restoring =
          !withdrawn &&
          previous?.withdrawn &&
          !attempt &&
          !attaching &&
          Object.keys(GoalCheckInput.fields).every((field) => {
            const key = field as keyof GoalCheck;
            return NodeUtil.isDeepStrictEqual(
              previous[key],
              command.check[field as keyof GoalCheckInput],
            );
          });
        if (attaching) {
          if (withdrawn || !previous || previous.withdrawn || attempt)
            return new GroupError({ reason: "check-conflict" });
          const author = previous.reportRecording?.actor;
          if (
            actor.kind === "thread" &&
            priorReport &&
            (author?.kind !== "thread" || !sameThread(author, actor))
          )
            return new GroupError({ reason: "check-scope" });
          if (
            actor.kind === "thread" &&
            (current.status === "done" || current.status === "dropped")
          )
            return new GroupError({ reason: "check-scope" });
          const { testReport: _report, ...submitted } = command.check;
          if (
            Object.entries(submitted).some(
              ([key, value]) =>
                !NodeUtil.isDeepStrictEqual(value, previous[key as keyof GoalCheck]),
            ) ||
            report.attachmentVersion !== expectedVersion + 1 ||
            report.supersedesVersion !== priorReport?.attachmentVersion ||
            ((report.selection === "skipped" || report.selection === "no-match") &&
              (report.executed.length > 0 || report.outcome !== "unknown"))
          ) {
            return new GroupError({ reason: "check-conflict" });
          }
        }
        if (attempt) {
          const { check } = command;
          if (
            (current.status !== null && current.status !== "active") ||
            previous?.status !== "pending" ||
            previous.withdrawn ||
            (previous.kind !== "review" && previous.kind !== "security") ||
            check.title !== previous.title ||
            check.kind !== previous.kind ||
            check.status !== "pending" ||
            check.revision === undefined ||
            check.revision !== previous.revision
          ) {
            return new GroupError({ reason: "check-scope" });
          }
          if (!check.reason?.trim()) return new GroupError({ reason: "check-reason-required" });
          if (
            check.summary !== undefined ||
            check.url !== undefined ||
            check.findings !== undefined ||
            check.decisionIds !== undefined ||
            check.testReport !== undefined
          )
            return new GroupError({ reason: "check-conflict" });
        }
        const keepRequirement = attaching || attempt || withdrawn || restoring;
        let content = keepRequirement ? previous : command.check;
        const userDefined = previous?.recordedBy.kind === "user" || previous?.userDefined;
        if (!attaching && !attempt && actor.kind === "thread") {
          if (
            current.status === "done" ||
            current.status === "dropped" ||
            content?.status === "waived"
          )
            return new GroupError({ reason: "check-scope" });
          // Another agent can fill an assigned step, but cannot replace the reviewer's verdict.
          if (
            userDefined ||
            (previous &&
              (previous.recordedBy.kind !== "thread" || !sameThread(previous.recordedBy, actor)))
          ) {
            if (
              previous?.status !== "pending" ||
              previous.withdrawn ||
              withdrawn ||
              (content?.status !== "passed" && content?.status !== "failed") ||
              content.title !== previous.title ||
              content.kind !== previous.kind ||
              (["summary", "reason", "revision", "url"] as const).some(
                (key) =>
                  previous[key] !== undefined &&
                  content?.[key] !== undefined &&
                  previous[key] !== content[key],
              )
            ) {
              return new GroupError({ reason: "check-scope" });
            }
            const { findings, decisionIds } = content;
            const {
              attemptOutcome: _outcome,
              attemptReason: _reason,
              attemptVersion: _attemptVersion,
              attemptRecording: _attemptRecording,
              ...previousContent
            } = previous;
            content = {
              ...previousContent,
              ...content,
              ...(findings === undefined
                ? {}
                : { findings: [...new Set([...(previous.findings ?? []), ...findings])] }),
              ...(decisionIds === undefined
                ? {}
                : { decisionIds: [...new Set([...(previous.decisionIds ?? []), ...decisionIds])] }),
            };
            if (!isGoalCheckInput(content)) return new GroupError({ reason: "check-conflict" });
          }
        }
        if (content === undefined || (withdrawn && previous?.withdrawn))
          return new GroupError({ reason: "check-conflict" });
        if (previous === undefined && checks.length >= MAX_GOAL_CHECKS)
          return new GroupError({ reason: "check-limit" });
        if (content.status === "waived" && !content.reason?.trim())
          return new GroupError({ reason: "check-reason-required" });
        if (
          !attaching &&
          !attempt &&
          !withdrawn &&
          content.decisionIds?.some(
            (id) => !current.decisions?.some((decision) => decision.id === id),
          )
        ) {
          return new GroupError({ reason: "check-decision-scope" });
        }
        const retainedReport = report ?? priorReport;
        const reportRecording = attaching ? { actor, at: this.now } : previous?.reportRecording;
        const revision = {
          ...content,
          ...(retainedReport === undefined ? {} : { testReport: retainedReport }),
          ...(reportRecording ? { reportRecording } : {}),
          id: checkId,
          version: expectedVersion + 1,
          recordedBy: keepRequirement && previous ? previous.recordedBy : actor,
          recordedAt: keepRequirement && previous ? previous.recordedAt : this.now,
          withdrawn,
          ...(attempt && command.check.reason !== undefined
            ? {
                attemptOutcome: "inconclusive" as const,
                attemptReason: command.check.reason,
                attemptVersion: expectedVersion + 1,
                attemptRecording: { actor, at: this.now },
              }
            : {}),
          ...((withdrawn && actor.kind === "user") ||
          (!attaching && !attempt && actor.kind === "thread" && userDefined)
            ? { userDefined: true as const }
            : {}),
        };
        update({
          checks:
            previous === undefined
              ? [...checks, revision]
              : checks.map((check) => (check === previous ? revision : check)),
        });
        const changes = this.checkChanges.get(current.id) ?? new Set<GoalCheck>();
        changes.add(revision);
        this.checkChanges.set(current.id, changes);
        break;
      }
      case "group.offer-review":
      case "group.withdraw-review":
      case "group.answer-review":
      case "group.keep-checking":
      case "group.stop-checking":
      case "group.check-now":
      case "group.false-alarm":
        // Each stands alone and is decided with more at hand than the goals.
        return new GroupError({ reason: "evidence-conflict" });
      case "group.record-decision":
      case "group.withdraw-decision": {
        if (current.kind !== "goal") return new GroupError({ reason: "goal-required" });

        const { decisionId, expectedVersion } = command;
        const decisions = current.decisions ?? [];
        const previous = decisions.find(({ id }) => id === decisionId);
        const changes =
          this.decisionChanges.get(current.id) ?? new Map<GoalDecisionId, GoalDecision>();
        if (
          changes.has(decisionId) ||
          expectedVersion !== (previous?.version ?? 0) ||
          (command.type === "group.withdraw-decision" && previous?.withdrawn)
        ) {
          return new GroupError({ reason: "decision-conflict" });
        }
        const content = command.type === "group.record-decision" ? command.decision : previous;
        if (content === undefined) return new GroupError({ reason: "decision-conflict" });
        if (previous === undefined && decisions.length >= MAX_GOAL_DECISIONS) {
          return new GroupError({ reason: "decision-limit" });
        }

        const revision: GoalDecision = {
          ...content,
          id: decisionId,
          version: expectedVersion + 1,
          recordedBy: context.actor,
          recordedAt: this.now,
          withdrawn: command.type === "group.withdraw-decision",
        };
        update({
          decisions:
            previous === undefined
              ? [...decisions, revision]
              : decisions.map((decision) => (decision === previous ? revision : decision)),
        });
        changes.set(decisionId, revision);
        this.decisionChanges.set(current.id, changes);
        break;
      }
      case "group.confirm":
        if (current.kind !== "goal") return new GroupError({ reason: "goal-required" });
        update(this.confirmation(context.actor));
        break;
      case "group.set-kind":
        if (command.kind === "goal" && !this.goalParent(current.parentId)) {
          return new GroupError({ reason: "goal-requires-initiative" });
        }
        if (
          command.kind === "group" &&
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
            : current.kind === "goal" && isGoalStatus(status);
        if (!valid) return new GroupError({ reason: "invalid-status" });
        const reason = command.reason;
        if (
          reason === undefined
            ? current.kind === "goal" && goalStatusNeedsReason(status)
            : current.kind !== "goal" || !goalStatusTakesReason(status)
        )
          return new GroupError({ reason: "invalid-status-reason" });
        const { waitsForGoalId } = command;
        if (waitsForGoalId !== undefined && (current.kind !== "goal" || status !== "blocked"))
          return new GroupError({ reason: "invalid-wait" });
        // A goal keeps waiting for a goal that was dropped while its reason is edited.
        if (waitsForGoalId != null && waitsForGoalId !== current.waitsForGoalId) {
          const failure = this.waitFailure(current.id, waitsForGoalId);
          if (failure !== undefined) return failure;
        }
        const isDone = status === "done";
        if (current.status !== status) {
          // The reason explained the status the goal leaves.
          const { statusReason: _reason, ...unexplained } = current;
          this.put(unexplained, {
            status,
            statusChangedAt: this.now,
            ...(current.keepChecking !== undefined && isDone !== (current.status === "done")
              ? {
                  keepChecking: checkingAfterStatus(
                    current.keepChecking,
                    isDone,
                    this.now,
                    context.freshId,
                    context.actor.kind === "user",
                  ),
                }
              : {}),
            ...(current.status === "paused" && status === "active" && context.actor.kind === "user"
              ? { userResumedAt: this.now }
              : {}),
            ...(reason === undefined ? {} : { statusReason: reason }),
            ...(waitsForGoalId == null ? {} : { waitsForGoalId }),
            ...(status === "blocked" ? { waitId: context.freshId } : {}),
          });
        } else if (reason !== undefined) {
          const { waitsForGoalId: previous, ...rest } = current;
          const next = waitsForGoalId === undefined ? previous : (waitsForGoalId ?? undefined);
          // Rewording why a goal waits for another goal leaves the wait the same.
          const sameWait = next !== undefined && next === previous;
          if (current.statusReason !== reason || next !== previous)
            this.put(rest, {
              statusReason: reason,
              ...(next === undefined ? {} : { waitsForGoalId: next }),
              ...(status !== "blocked" || sameWait ? {} : { waitId: context.freshId }),
            });
        }
        break;
      }
      case "group.wait-over":
        if (current.kind !== "goal" || current.status !== "blocked")
          return new GroupError({ reason: "goal-not-blocked" });
        this.reportedWaits.set(current.id, current);
        update({ status: "active", statusChangedAt: this.now });
        break;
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
        if (context.actor.kind !== "user") {
          if (current.kind !== "goal") return new GroupError({ reason: "goal-required" });
          if (current.trackerLinks.some((link) => isSameTicket(link, command.link))) break;
        }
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
        if (current.kind === "goal" && !this.goalParent(command.parentId, current.id)) {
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
            : {
                ...withoutHome(current),
                ...placedIn(command.parentId, this.homeOf(current)),
              };
        const siblings = this.siblings(moved);
        siblings.splice(command.order ?? siblings.length, 0, moved);
        this.placeGroups(siblings);
        break;
      }
      case "group.delete": {
        const children = this.childrenOf(current.id);
        const place = placedIn(current.parentId, this.homeOf(current));
        this.groups.delete(current.id);
        for (const member of this.members(current.id)) this.memberships.delete(member.id);
        this.placeGroups(this.siblings(current));
        let nextOrder = current.order;
        // Goals left without an initiative become plain groups, subgoals flattened beside them.
        const demote = (child: Group) =>
          child.kind === "goal" && !this.goalParent(current.parentId);
        for (const child of children.flatMap((child) =>
          demote(child) ? this.goalSubtree(child) : [child],
        )) {
          const {
            statusReason: _reason,
            waitsForGoalId: _waitsForGoalId,
            waitId: _waitId,
            decisions: _decisions,
            checks: _checks,
            sourceCheckSnapshots: _snapshots,
            documentLinks: _links,
            keepChecking: _keepChecking,
            ...plain
          } = child;
          const promoted =
            child.kind === "goal" && !this.goalParent(current.parentId)
              ? { ...plain, ...place, ...this.kindPatch("group") }
              : { ...child, ...place };
          if (child.parentId !== current.id) this.placeGroups(this.siblings(child));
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
        const watches =
          "relation" in command && command.relation === "watches" && current.kind !== "group";
        // Every update costs the watcher a turn, so an agent subscribes only itself.
        if (
          watches &&
          context.actor.kind !== "user" &&
          (context.actor.kind === "system" || !sameThread(context.actor, thread))
        )
          return new GroupError({ reason: "invalid-watch" });
        // A watch belongs to its thread, and a program has none.
        if (
          context.actor.kind === "system" &&
          command.type !== "membership.add" &&
          (member?.watch !== undefined || member?.relation === "watches")
        )
          return new GroupError({ reason: "program-not-allowed" });
        if (command.type === "membership.add") {
          if (!context.threads.has(thread.threadId))
            return new GroupError({ reason: "thread-not-found" });
          if (command.watch !== undefined && !watches)
            return new GroupError({ reason: "invalid-watch" });
          this.addMember(
            current.id,
            thread,
            context.freshId,
            context.actor,
            command.order,
            command.relation,
            watches ? { ...command.watch, id: context.freshId } : undefined,
          );
          break;
        }
        if (command.type === "membership.remove") {
          if (member !== undefined) this.removeMember(current, member);
          break;
        }
        if (member === undefined) return new GroupError({ reason: "membership-not-found" });
        if (command.type === "membership.set-relation") {
          const { watch: previous, ...rest } = member;
          const watch = watches ? (previous ?? { id: context.freshId }) : undefined;
          if (member.relation !== command.relation || watch !== previous) {
            this.memberships.set(member.id, {
              ...rest,
              relation: command.relation,
              ...(watch === undefined ? {} : { watch }),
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
