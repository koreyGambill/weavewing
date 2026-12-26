import type { Atom } from "effect/reactivity";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import { sameThread, type InitiativeGoalRow } from "@weave/client-runtime/goals";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import { resolveThreadActivityTimestamp } from "@weave/client-runtime/state/thread-sort";
import type {
  Group,
  GroupMembership,
  GroupProjection,
  GroupTicketStates,
  ScopedProjectRef,
} from "@weave/contracts";
import type { EnvironmentPresentation } from "../../state/environments";
import type { connectedGroupReadStatesAtom } from "../../state/groups";
import type { ArcPlace } from "./arcSection";

export type ReadStates = Atom.Type<typeof connectedGroupReadStatesAtom>;
type ArcComputer = Pick<EnvironmentPresentation, "environmentId" | "label"> & {
  readonly entry: Pick<EnvironmentPresentation["entry"], "enabled">;
  readonly connection: Pick<EnvironmentPresentation["connection"], "phase">;
};

export type InitiativeThreadShell = Pick<
  EnvironmentThreadShell,
  | "environmentId"
  | "id"
  | "projectId"
  | "title"
  | "archivedAt"
  | "settledOverride"
  | "latestUserMessageAt"
  | "latestRun"
  | "updatedAt"
>;

export interface InitiativeThreadRow<T extends InitiativeThreadShell> {
  readonly member: GroupMembership;
  /** Undefined when the shell list does not hold the thread, as for archived or older settled ones. */
  readonly shell: T | undefined;
  /** ISO time of the thread's last activity, or null when its shell is not loaded. */
  readonly activity: string | null;
}

const isSettled = (shell: InitiativeThreadShell | undefined) =>
  shell === undefined || shell.archivedAt !== null || shell.settledOverride === "settled";

/**
 * The threads on an arc or any of its goals, each once, split into the ones still in play and the
 * settled ones, each with the most recently active first.
 */
export function initiativeThreadRows<T extends InitiativeThreadShell>(
  projection: Pick<GroupProjection, "memberships">,
  groupIds: ReadonlySet<Group["id"]>,
  shells: readonly T[],
) {
  const members = new Map<string, GroupMembership>();
  for (const member of projection.memberships) {
    if (!groupIds.has(member.groupId)) continue;
    const key = scopedThreadKey(member.thread);
    // Watching the arc says less than working on one of its goals.
    if (!members.has(key) || member.relation === "member") members.set(key, member);
  }
  const rows: InitiativeThreadRow<T>[] = [...members.values()].map((member) => {
    const shell = shells.find((candidate) =>
      sameThread(member.thread, {
        environmentId: candidate.environmentId,
        threadId: candidate.id,
      }),
    );
    return {
      member,
      shell,
      activity: shell ? resolveThreadActivityTimestamp(shell) : null,
    };
  });
  const sorted = rows.toSorted(
    (a, b) =>
      (b.activity ? Date.parse(b.activity) : 0) - (a.activity ? Date.parse(a.activity) : 0) ||
      a.member.order - b.member.order,
  );
  return {
    active: sorted.filter((row) => !isSettled(row.shell)),
    settled: sorted.filter((row) => isSettled(row.shell)),
  };
}

/** How many of an arc's goals are done, leaving out the dropped ones. */
export function arcProgress(rows: ReadonlyArray<Pick<InitiativeGoalRow, "goal">>) {
  const counted = rows.filter(({ goal }) => goal.status !== "dropped");
  const progress = {
    done: counted.filter(({ goal }) => goal.status === "done").length,
    total: counted.length,
  };
  const { done, total } = progress;
  return { ...progress, text: total > 0 ? `${done} of ${total} goals done` : "no goals yet" };
}

/** The home project first, then each other project an initiative thread belongs to. */
export function initiativeProjects(
  initiative: Pick<Group, "homeProject">,
  shells: ReadonlyArray<InitiativeThreadShell | undefined>,
): ScopedProjectRef[] {
  const refs = [initiative.homeProject];
  for (const shell of shells) {
    if (
      shell &&
      !refs.some(
        (ref) => ref.environmentId === shell.environmentId && ref.projectId === shell.projectId,
      )
    )
      refs.push({ environmentId: shell.environmentId, projectId: shell.projectId });
  }
  return refs;
}

/** Other initiatives that share at least one thread with this one, most shared first. */
export function relatedInitiatives(
  projection: Pick<GroupProjection, "groups" | "memberships">,
  initiative: Pick<Group, "id">,
) {
  const own = new Set(
    projection.memberships
      .filter((member) => member.groupId === initiative.id)
      .map((member) => scopedThreadKey(member.thread)),
  );
  const shared = new Map<Group["id"], number>();
  for (const member of projection.memberships) {
    if (member.groupId !== initiative.id && own.has(scopedThreadKey(member.thread)))
      shared.set(member.groupId, (shared.get(member.groupId) ?? 0) + 1);
  }
  return projection.groups
    .filter((group) => group.kind === "initiative" && shared.has(group.id))
    .map((group) => ({ group, shared: shared.get(group.id)! }))
    .toSorted((a, b) => b.shared - a.shared || a.group.name.localeCompare(b.group.name));
}

/**
 * Whether to offer closing the initiative. Every linked ticket must be known done and every goal
 * done or dropped. `states` is null until the tickets are known, and empty for an arc without any,
 * whose goals decide alone. A dismissal holds only for the tickets, or without any the number of
 * goals, there were when "Not yet" was chosen.
 */
export function closeOffer(
  states: GroupTicketStates | null,
  goals: readonly Pick<Group, "status">[],
  dismissed: string | null,
): { readonly count: number; readonly signature: string } | null {
  if (!states?.every((state) => state.done === true)) return null;
  if (states.length === 0 && goals.length === 0) return null;
  if (!goals.every((goal) => goal.status === "done" || goal.status === "dropped")) return null;
  const signature =
    states.length === 0
      ? `goals:${goals.length}`
      : states
          .map((state) => state.linkId)
          .toSorted()
          .join(",");
  return signature === dismissed ? null : { count: states.length, signature };
}

/** Why a computer this app knows shows no arcs now, or null while it is connected or starting. */
export function unreachable({ entry, connection, label }: ArcComputer) {
  if (!entry.enabled) return null;
  switch (connection.phase) {
    case "offline":
    case "reconnecting":
      return `${label} is offline`;
    case "error":
    case "session-expired":
    case "access-removed":
    case "unsupported":
      return `${label} can't be reached`;
    default:
      return null;
  }
}

const isLoading = ({ state }: ReadStates[number]) =>
  state.kind === "loading" || (state.kind === "readable" && state.result._tag === "Initial");

/** Why the list holds no arc. */
export function emptyMessage(connected: ReadStates) {
  if (connected.length === 0) return "No connected environments.";
  if (connected.some(isLoading)) return "Loading arcs…";
  if (connected.some(({ state }) => state.kind === "readable" && state.result._tag === "Success"))
    return "No arcs yet.";
  if (connected.some(({ state }) => state.kind === "readable")) return "Could not load arcs.";
  return "You need read access to view arcs.";
}

/**
 * Whether an arc that is not here is gone, and not on a computer whose arcs cannot be read now. One
 * named without its computer may be on any, so then every computer in use has to have answered.
 */
export function arcGone(
  { groupId, environmentId }: ArcPlace,
  connected: ReadStates,
  environments: readonly ArcComputer[],
  /** False until every computer this app knows is listed. */
  knowsComputers: boolean,
) {
  if (groupId === null) return true;
  if (!knowsComputers) return false;
  return environments
    .filter((home) =>
      environmentId === null ? home.entry.enabled : home.environmentId === environmentId,
    )
    .every((home) =>
      connected.some(
        ({ environmentId: id, state }) =>
          id === home.environmentId && state.kind === "readable" && state.result._tag === "Success",
      ),
    );
}

/** Why the arc a link or an earlier visit names is not here. */
export function missingMessage(
  { groupId, environmentId }: ArcPlace,
  connected: ReadStates,
  environments: readonly ArcComputer[],
  /** False until every computer this app knows is listed. */
  knowsComputers: boolean,
) {
  if (groupId === null) return "Arc not found.";
  const candidates =
    environmentId === null
      ? connected
      : connected.filter((candidate) => candidate.environmentId === environmentId);
  const home = environments.find((candidate) => candidate.environmentId === environmentId);
  if (environmentId !== null && !home && knowsComputers)
    return "This arc is on a computer that is no longer in this app.";
  if (home && !home.entry.enabled)
    return `${home.label} is turned off in this app, so this arc can't be shown.`;
  const away = home ? unreachable(home) : null;
  if (candidates.length === 0 && away !== null)
    return `${away}. This arc shows once that computer is back.`;
  if (candidates.length === 0 || candidates.some(isLoading)) return "Loading arc…";
  if (!candidates.some(({ state }) => state.kind === "readable"))
    return "You need read access to view this arc.";
  if (candidates.some(({ state }) => state.kind === "readable" && state.result._tag === "Failure"))
    return "Could not load the arc.";
  if (environmentId !== null) return "Arc not found.";
  // A link that names no computer may mean one that has not answered.
  const reasons = environments
    .filter(
      ({ entry, environmentId: id }) =>
        entry.enabled && !connected.some((other) => other.environmentId === id),
    )
    .map(unreachable);
  if (!knowsComputers || reasons.includes(null)) return "Loading arc…";
  return reasons[0] ? `${reasons[0]}, and this arc may be on it.` : "Arc not found.";
}
