import {
  EnvironmentId,
  GOAL_WAIT_OVER_HINT,
  Group,
  GroupMembershipId,
  GroupTrackerLinkId,
  OrchestratorMcpThreadGroupUpdateInput,
  ProjectId,
  ThreadId,
  type GroupCommand,
} from "@weave/contracts";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { GroupDecision } from "../../apps/server/src/orchestration-v2/groups/GroupDecision.ts";
import {
  renderTicketReminder,
  shownTrackerLinks,
  ticketsToSettle,
} from "../../apps/server/src/orchestration-v2/groups/ticketReminder.ts";

/** One group, initiative or goal a case starts with. */
export const LayoutGroup = Schema.Struct({
  id: Group.fields.id,
  name: Group.fields.name,
  kind: Group.fields.kind,
  parentId: Group.fields.parentId,
  notes: Schema.optional(Group.fields.notes),
  /** Active unless given. */
  status: Schema.optional(Group.fields.status),
  statusReason: Group.fields.statusReason,
  waitsForGoalId: Group.fields.waitsForGoalId,
  /** Linked Bitwing tickets, `closed` as the tracker tells it or null when it cannot. */
  tickets: Schema.optional(
    Schema.Array(Schema.Struct({ key: Schema.String, closed: Schema.NullOr(Schema.Boolean) })),
  ),
});
type LayoutGroup = typeof LayoutGroup.Type;

const AT = "2026-12-01T09:00:00.000Z";
const environmentId = EnvironmentId.make("eval-environment");
const projectId = ProjectId.make("acme-app");
const caller = ThreadId.make("current-thread");
const decodeUpdate = Schema.decodeUnknownResult(OrchestratorMcpThreadGroupUpdateInput);

/** A ticket link as the server stores it: one sent without an id gets one, the same each replay. */
export const storedTrackerLink = <Link extends { readonly id?: string; readonly key: string }>(
  link: Link,
) => ({
  ...link,
  id: GroupTrackerLinkId.make(
    link.id ??
      `00000000-0000-4000-8000-${Buffer.from(link.key).toString("hex").slice(-12).padStart(12, "0")}`,
  ),
});

const commandsFor = (input: OrchestratorMcpThreadGroupUpdateInput): ReadonlyArray<GroupCommand> => {
  const { groupId } = input;
  switch (input.action) {
    case "create_group":
    case "create_initiative":
      return [
        {
          type: "group.create",
          groupId,
          name: input.name,
          kind: input.action === "create_group" ? "group" : "initiative",
          homeProjectId: projectId,
        },
        ...(input.threadIds ?? []).map((threadId) => ({
          type: "membership.add" as const,
          groupId,
          threadId,
        })),
      ];
    case "create_goal":
      return [
        {
          type: "group.create",
          groupId,
          name: input.name,
          kind: "goal",
          parentId: input.parentGoalId ?? input.initiativeId,
        },
        ...(input.notes === undefined
          ? []
          : [{ type: "group.set-notes" as const, groupId, notes: input.notes }]),
      ];
    case "link_ticket":
      return [
        { type: "group.add-tracker-link", groupId, link: storedTrackerLink(input.trackerLink) },
      ];
    case "move":
      return [{ type: "group.move", groupId, parentId: input.parentId }];
    case "rename":
      return [{ type: "group.rename", groupId, name: input.name }];
    case "set_notes":
      return [{ type: "group.set-notes", groupId, notes: input.notes }];
    case "set_status":
      return [
        {
          type: "group.set-status",
          groupId,
          status: input.status,
          ...(input.reason === undefined ? {} : { reason: input.reason }),
          ...(input.waitsForGoalId === undefined ? {} : { waitsForGoalId: input.waitsForGoalId }),
        },
      ];
    case "wait_over":
      return [{ type: "group.wait-over", groupId }];
    case "add":
      return [
        {
          type: "membership.add",
          groupId,
          threadId: input.threadId ?? caller,
          ...(input.relation === undefined ? {} : { relation: input.relation }),
          ...(input.events === undefined && input.once === undefined
            ? {}
            : {
                watch: {
                  ...(input.events === undefined ? {} : { events: input.events }),
                  ...(input.once === undefined ? {} : { once: input.once }),
                },
              }),
        },
      ];
    case "remove":
      return [{ type: "membership.remove", groupId, threadId: input.threadId ?? caller }];
    default:
      return [];
  }
};

/**
 * Applies `weave_thread_group_update` inputs in order with Weave's own decision code. `failure` is
 * why the last input was refused; a refused input changes nothing.
 */
export function replayGroupLayout(
  before: ReadonlyArray<LayoutGroup>,
  inputs: ReadonlyArray<unknown>,
) {
  let state: ReturnType<GroupDecision["snapshot"]> = {
    groups: before.map(({ notes, tickets, ...group }, order) => ({
      ...group,
      notes: notes ?? "",
      order,
      homeProject: { environmentId, projectId },
      status: group.status ?? (group.kind === "group" ? null : "active"),
      statusChangedAt: null,
      notesEditedAt: null,
      leadThread: null,
      briefRef: null,
      trackerLinks: (tickets ?? []).map(({ key }, index) => ({
        id: GroupTrackerLinkId.make(
          `00000000-0000-4000-9000-${String(order * 100 + index).padStart(12, "0")}`,
        ),
        tracker: "bitwing",
        target: "ticket" as const,
        key,
        createdAt: AT,
        updatedAt: AT,
      })),
      createdAt: AT,
      updatedAt: AT,
    })),
    memberships: [],
  };
  let failure: string | undefined;
  let added = 0;
  for (const input of inputs) {
    const decoded = decodeUpdate(input);
    failure = Result.isFailure(decoded) ? decoded.failure.message : undefined;
    if (Result.isFailure(decoded)) continue;
    const decision = new GroupDecision({ sequence: 1, ...state }, AT);
    const commands = commandsFor(decoded.success);
    const threads = new Set(
      commands.flatMap((command) => (command.type === "membership.add" ? [command.threadId] : [])),
    );
    for (const command of commands) {
      const refused = decision.apply(command, {
        environmentId,
        actor: { kind: "thread", environmentId, threadId: caller },
        projects: new Set([projectId]),
        threads,
        threadProjects: new Map(),
        topLevelThreads: threads,
        threadAccess: new Map([
          [
            caller,
            {
              linked: false,
              delegated: false,
              runtimeMode: "full-access",
              interactionMode: "default",
            },
          ],
        ]),
        freshId: GroupMembershipId.make(
          `00000000-0000-4000-8000-${String(++added).padStart(12, "0")}`,
        ),
      });
      if (refused !== undefined) {
        failure = refused.message;
        break;
      }
    }
    if (failure === undefined) state = decision.snapshot();
  }
  return { ...state, failure };
}

/** What Weave adds to its answer when `input` marked a goal done. */
export function layoutTicketReminder(
  before: ReadonlyArray<LayoutGroup>,
  { groups }: Pick<ReturnType<typeof replayGroupLayout>, "groups">,
  input: Record<string, unknown>,
) {
  if (input.action !== "set_status" || input.status !== "done") return "";
  const goal = groups.find(({ id }) => id === input.groupId);
  if (goal === undefined) return "";
  const closed = new Map(
    before.flatMap(({ tickets }) => tickets ?? []).map((ticket) => [ticket.key, ticket.closed]),
  );
  const keys = ticketsToSettle(groups, goal.id);
  return renderTicketReminder(
    keys.filter((key) => closed.get(key) === false),
    keys.filter((key) => closed.get(key) === null),
  );
}

/** What `weave_group_list` answers for a layout. */
export function listGroupLayout(
  { groups }: Pick<ReturnType<typeof replayGroupLayout>, "groups">,
  input: Record<string, unknown>,
) {
  const summary = ({ statusReason, waitsForGoalId, ...group }: Group) => ({
    id: group.id,
    name: group.name,
    parentId: group.parentId,
    homeProject: group.homeProject,
    kind: group.kind,
    order: group.order,
    status: group.status,
    ...(statusReason === undefined ? {} : { statusReason }),
    ...(waitsForGoalId === undefined ? {} : { waitsForGoalId }),
  });
  const id = input.goalId ?? input.groupId;
  if (id === undefined)
    return input.history === undefined
      ? { groups: groups.map(summary) }
      : { groups: [], history: { entries: [], nextBeforeSequence: null } };
  const group = groups.find((candidate) => candidate.id === id);
  if (group === undefined) return undefined;
  return input.goalId === undefined
    ? { groups: [summary(group)], documentLinks: [] }
    : {
        groups: [summary(group)],
        ...(group.status === "blocked" && { whenWaitIsOver: GOAL_WAIT_OVER_HINT }),
        notes: group.notes,
        ...shownTrackerLinks(group),
        decisions: [],
        checks: [],
      };
}

/** The layout as a case names it: parents by name, members by thread ID. */
export const describeGroupLayout = ({
  groups,
  memberships,
}: Pick<ReturnType<typeof replayGroupLayout>, "groups" | "memberships">) =>
  groups.map(({ id, name, kind, status, parentId }) => ({
    id,
    name,
    kind,
    status,
    parent: groups.find((group) => group.id === parentId)?.name ?? null,
    threads: memberships
      .filter((membership) => membership.groupId === id)
      .map((membership) => String(membership.thread.threadId)),
  }));
