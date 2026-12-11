import { scopedThreadKey } from "@weave/client-runtime/environment";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import { resolveThreadActivityTimestamp } from "@weave/client-runtime/state/thread-sort";
import type {
  Group,
  GroupMembership,
  GroupProjection,
  GroupTicketStates,
  ScopedProjectRef,
} from "@weave/contracts";
import type { WaitingToolRow } from "../questions/waitingTool.logic";
import { sameThread } from "./goals";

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
  readonly lead: boolean;
  /** ISO time of the thread's last activity, or null when its shell is not loaded. */
  readonly activity: string | null;
}

const isSettled = (shell: InitiativeThreadShell | undefined) =>
  shell === undefined || shell.archivedAt !== null || shell.settledOverride === "settled";

/**
 * The initiative's own member and watched threads, split into the ones still in play and the
 * settled ones. Each list puts the lead first, then the most recently active.
 */
export function initiativeThreadRows<T extends InitiativeThreadShell>(
  projection: Pick<GroupProjection, "memberships">,
  initiative: Pick<Group, "id" | "leadThread">,
  shells: readonly T[],
) {
  const rows: InitiativeThreadRow<T>[] = projection.memberships
    .filter((member) => member.groupId === initiative.id)
    .map((member) => {
      const shell = shells.find((candidate) =>
        sameThread(member.thread, {
          environmentId: candidate.environmentId,
          threadId: candidate.id,
        }),
      );
      return {
        member,
        shell,
        lead: sameThread(initiative.leadThread, member.thread),
        activity: shell ? resolveThreadActivityTimestamp(shell) : null,
      };
    });
  const sorted = rows.toSorted(
    (a, b) =>
      Number(b.lead) - Number(a.lead) ||
      (b.activity ? Date.parse(b.activity) : 0) - (a.activity ? Date.parse(a.activity) : 0) ||
      a.member.order - b.member.order,
  );
  return {
    active: sorted.filter((row) => !isSettled(row.shell)),
    settled: sorted.filter((row) => isSettled(row.shell)),
  };
}

/** Open questions from the Waiting tool's rows that belong to the initiative's threads. */
export function initiativeQuestions(
  questions: readonly WaitingToolRow[],
  projection: Pick<GroupProjection, "memberships">,
  initiative: Pick<Group, "id" | "leadThread">,
) {
  const keys = new Set(
    projection.memberships
      .filter((member) => member.groupId === initiative.id)
      .map((member) => scopedThreadKey(member.thread)),
  );
  if (initiative.leadThread) keys.add(scopedThreadKey(initiative.leadThread));
  return questions.filter((row) => keys.has(scopedThreadKey(row.thread)));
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
 * done or dropped, and a dismissal holds only for the set of tickets that was linked when "Not yet"
 * was chosen.
 */
export function closeOffer(
  states: GroupTicketStates | null,
  goals: readonly Pick<Group, "status">[],
  dismissed: string | null,
): { readonly count: number; readonly signature: string } | null {
  if (!states?.length || !states.every((state) => state.done === true)) return null;
  if (!goals.every((goal) => goal.status === "done" || goal.status === "dropped")) return null;
  const signature = states
    .map((state) => state.linkId)
    .toSorted()
    .join(",");
  return signature === dismissed ? null : { count: states.length, signature };
}
