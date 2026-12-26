import { randomUUID } from "../../lib/utils";
import { useAtomValue } from "@effect/atom-react";
import { parseScopedThreadKey, scopedThreadKey } from "@weave/client-runtime/environment";
import { createEnvironmentGuardedRpcQueryAtomFamily } from "@weave/client-runtime/state/runtime";
import {
  CommandId,
  GroupError,
  WS_METHODS,
  type EnvironmentId,
  type GoalDecision,
  type GroupCommand,
  type GroupId,
  type ScopedThreadRef,
  type ThreadId,
} from "@weave/contracts";
import { Cause, Option, Schema } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { useEffect, useState } from "react";
import { connectionAtomRuntime } from "../../connection/runtime";
import { useClientSettings } from "../../hooks/useSettings";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { groupEnvironment, groupProjectionQueryAtom } from "../../state/groups";
import { liveShellEnvironmentIdsAtom } from "../../state/shell";
import { waitingCardsEnvironmentIdsAtom } from "../../state/threadQuestions";
import { archivedThreadTitles, goalArchiveEnvironments } from "@weave/client-runtime/goal-brief";
import {
  decisionSourcesVersion,
  initiativeGoalTree,
  repeatableCommandIds,
  type InitiativeGoalRow,
} from "@weave/client-runtime/goals";
import { useArchivedThreadSnapshots } from "../../lib/archivedThreadsState";
import { goalRequestIndex, type GoalRequestScope } from "@weave/client-runtime/goal-requests";
import { environmentThreadShells, threadFamilies } from "../../state/threads";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";

export const groupHistory = createEnvironmentGuardedRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "groups:history",
  tag: WS_METHODS.groupsHistory,
  staleTimeMs: 0,
  idleTtlMs: 0,
});

const { threadShellAtom } = environmentThreadShells;

/** Says something new when an arc, one of its goals or a thread linked to them has changed. */
const arcVersionAtom = Atom.family((key: string) => {
  const [environmentId, arcId] = JSON.parse(key) as [EnvironmentId, string];
  return Atom.make((get) => {
    const projection = AsyncResult.getOrElse(
      get(groupProjectionQueryAtom(environmentId)),
      () => null,
    );
    const arc = projection?.groups.find(({ id }) => id === arcId);
    if (!projection || !arc) return "";
    const groups = [arc, ...initiativeGoalTree(projection.groups, arc).map(({ goal }) => goal)];
    const ids = new Set(groups.map(({ id }) => id));
    const links = projection.memberships.filter(({ groupId }) => ids.has(groupId));
    return [...groups, ...links].map(({ id, updatedAt }) => `${id} ${updatedAt}`).join();
  });
});

/** An arc's newest changes, read again whenever the arc changes, for a timeline left open. */
export const groupTimeline = createEnvironmentGuardedRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "groups:timeline",
  tag: WS_METHODS.groupsHistory,
  staleTimeMs: 0,
  idleTtlMs: 0,
  refreshTrigger: ({ environmentId, input }) =>
    arcVersionAtom(JSON.stringify([environmentId, input.initiativeId])),
});

/**
 * Changes when a goal, its links or its open questions do, or when a run of one of its threads or
 * its arc's lead starts, ends or stops on the user. Other updates within a run leave it alone, so an
 * open goal is not read again while an agent just works.
 */
const goalPhasesVersionAtom = Atom.family((key: string) => {
  const [environmentId, goalId] = JSON.parse(key) as [EnvironmentId, string];
  return Atom.make((get) => {
    const projection = AsyncResult.getOrElse(
      get(groupProjectionQueryAtom(environmentId)),
      () => null,
    );
    const goal = projection?.groups.find(({ id }) => id === goalId);
    if (!projection || !goal) return "";
    const links = projection.memberships.filter(({ groupId }) => groupId === goalId);
    const groups = new Map(projection.groups.map((group) => [group.id, group]));
    let arc = goal;
    while (arc.kind === "goal" && arc.parentId !== null && groups.has(arc.parentId))
      arc = groups.get(arc.parentId)!;
    const threadIds = new Set(
      [...links.map(({ thread }) => thread), arc.leadThread].flatMap((thread) =>
        thread?.environmentId === environmentId ? [thread.threadId] : [],
      ),
    );
    const runs = [...threadIds].map((threadId) => {
      const shell = get(environmentThreadShells.threadShellAtom({ environmentId, threadId }));
      const run = shell?.latestRun;
      if (!run) return "";
      const waits = shell.hasPendingApprovals || shell.hasPendingUserInput;
      return `${run.runId}:${run.completedAt !== null ? "done" : waits ? "waits" : "open"}`;
    });
    const asked = goalRequestIndex(get(environmentThreadShells.threadShellsAtom), {
      live: get(liveShellEnvironmentIdsAtom),
      questionsOn: get(waitingCardsEnvironmentIdsAtom),
    }).byGroup.get(`${environmentId}:${goalId}`);
    return JSON.stringify([
      goal.updatedAt,
      goal.reportedSequence,
      links.map(({ id, updatedAt }) => [id, updatedAt]),
      runs,
      asked?.map(({ id }) => id).toSorted() ?? [],
      decisionSourcesVersion(goal, (ref) => get(threadShellAtom(ref))),
    ]);
  });
});

/** An opened goal's phases, worked out by the server. */
export const goalPhasesQuery = createEnvironmentGuardedRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "groups:goal-phases",
  tag: WS_METHODS.groupsGoalPhases,
  staleTimeMs: 0,
  idleTtlMs: 0,
  refreshTrigger: ({ environmentId, input }) =>
    goalPhasesVersionAtom(JSON.stringify([environmentId, input.goalId])),
});

const goalDecisionsVersionAtom = Atom.family((key: string) => {
  const [environmentId, goalId] = JSON.parse(key) as [EnvironmentId, string];
  return Atom.make((get) => {
    const projection = AsyncResult.getOrElse(
      get(groupProjectionQueryAtom(environmentId)),
      () => null,
    );
    const goal = projection?.groups.find(({ id }) => id === goalId);
    return goal ? decisionSourcesVersion(goal, (ref) => get(threadShellAtom(ref))) : "";
  });
});

/** What stands behind a goal's decisions that agents recorded as the user's. */
const goalDecisionSourcesQuery = createEnvironmentGuardedRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "groups:goal-decision-sources",
  tag: WS_METHODS.groupsGoalDecisionSources,
  staleTimeMs: 0,
  idleTtlMs: 0,
  refreshTrigger: ({ environmentId, input }) =>
    goalDecisionsVersionAtom(JSON.stringify([environmentId, input.goalId])),
});

/** What stands behind this version of a decision; null until read, or where nothing needs to. */
export function useDecisionBasis(
  goal: { readonly environmentId: EnvironmentId; readonly goalId: GroupId } | undefined,
  { id, version }: Pick<GoalDecision, "id" | "version">,
) {
  const canRead = useAtomValue(
    goalDecisionSourcesQuery.permissionAtom(goal?.environmentId ?? null),
  );
  const { data } = useEnvironmentQuery(
    goal && canRead
      ? goalDecisionSourcesQuery({
          environmentId: goal.environmentId,
          input: { goalId: goal.goalId },
        })
      : null,
  );
  return (
    data?.decisions.find((basis) => basis.decisionId === id && basis.version === version) ?? null
  );
}

export const groupTicketStates = createEnvironmentGuardedRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "groups:ticket-states",
  tag: WS_METHODS.groupsTicketStates,
  staleTimeMs: 0,
  idleTtlMs: 0,
  refreshTrigger: ({ environmentId }) => groupProjectionQueryAtom(environmentId),
});

/** Document links of an arc or goal whose file is gone, read again when any arc or goal changes. */
export const groupMissingDocuments = createEnvironmentGuardedRpcQueryAtomFamily(
  connectionAtomRuntime,
  {
    label: "groups:missing-documents",
    tag: WS_METHODS.groupsMissingDocuments,
    staleTimeMs: 0,
    idleTtlMs: 0,
    refreshTrigger: ({ environmentId }) => groupProjectionQueryAtom(environmentId),
  },
);

export function useInitiativesEnabled() {
  return useClientSettings((settings) => settings.initiativesEnabled);
}

export function useGroupProjection(environmentId: EnvironmentId | null) {
  const enabled = useInitiativesEnabled();
  return useEnvironmentQuery(
    enabled && environmentId ? groupProjectionQueryAtom(environmentId) : null,
  );
}

/** Titles of a goal's archived threads by thread key, read only when one it links to is missing. */
export function useArchivedGoalThreads(row: Pick<InitiativeGoalRow, "assignments"> | null) {
  const live = useLiveShellEnvironments();
  const { snapshots } = useArchivedThreadSnapshots(row ? goalArchiveEnvironments(row, live) : []);
  return archivedThreadTitles(snapshots);
}

/** Environments whose thread shells reflect the server now; goal status trusts only these. */
export function useLiveShellEnvironments() {
  return useAtomValue(liveShellEnvironmentIdsAtom);
}

/** Where goals can read tagged questions: live environments with agent questions on. */
export function useGoalRequestScope(): GoalRequestScope {
  return {
    live: useLiveShellEnvironments(),
    questionsOn: useAtomValue(waitingCardsEnvironmentIdsAtom),
  };
}

/**
 * Keeps the families of linked threads a live shell leaves out (idle subagents, older settled
 * threads) in the shell rows, so goal status reads their real state instead of a missing one.
 */
export function useLinkedThreadFamilies(
  linked: readonly ScopedThreadRef[],
  threads: ReadonlyArray<{ environmentId: EnvironmentId; id: ScopedThreadRef["threadId"] }>,
  live: ReadonlySet<EnvironmentId>,
) {
  const listed = new Set(
    threads.map((thread) =>
      scopedThreadKey({ environmentId: thread.environmentId, threadId: thread.id }),
    ),
  );
  // Sticks to a held thread while it stays linked, so the row its family brings in does not release it.
  const [held, setHeld] = useState("[]");
  const wasHeld = new Set(JSON.parse(held) as string[]);
  const next = JSON.stringify(
    [
      ...new Set(
        linked
          .filter((ref) => {
            const key = scopedThreadKey(ref);
            return wasHeld.has(key) || (live.has(ref.environmentId) && !listed.has(key));
          })
          .map(scopedThreadKey),
      ),
    ].toSorted(),
  );
  if (next !== held) setHeld(next);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- holds linked threads' families in the thread family registry while a goal view shows them
  useEffect(() => {
    const byEnvironment = new Map<EnvironmentId, ThreadId[]>();
    for (const key of JSON.parse(held) as string[]) {
      const ref = parseScopedThreadKey(key);
      if (ref === null) continue;
      const threadIds = byEnvironment.get(ref.environmentId);
      if (threadIds === undefined) byEnvironment.set(ref.environmentId, [ref.threadId]);
      else threadIds.push(ref.threadId);
    }
    const releases = Array.from(byEnvironment, ([environmentId, threadIds]) =>
      threadFamilies.mountMany(appAtomRegistry, environmentId, threadIds),
    );
    return () => {
      for (const release of releases) release();
    };
  }, [held]);
}

export function useCanEditGoals(environmentId: EnvironmentId | null) {
  return useAtomValue(groupEnvironment.dispatch.permissionAtom(environmentId));
}

const isGroupError = Schema.is(GroupError);

export function useGoalMutation(environmentId: EnvironmentId, requestId?: CommandId) {
  const allowed = useCanEditGoals(environmentId);
  const dispatch = useAtomCommand(groupEnvironment.dispatch);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ids] = useState(() => repeatableCommandIds(() => CommandId.make(randomUUID())));

  async function change(...commands: GroupCommand[]) {
    if (!allowed || pending) return false;
    const commandId = requestId ?? ids.idFor(commands);
    setPending(true);
    setError(null);
    const result = await dispatch({ environmentId, input: { commandId, commands } });
    setPending(false);
    if (result._tag === "Success") {
      ids.succeeded();
      return true;
    }
    const failure = Option.getOrNull(Cause.findErrorOption(result.cause));
    setError(isGroupError(failure) ? failure.message : "Could not save the change.");
    return false;
  }

  return { allowed, pending, error, change, clearError: () => setError(null) };
}
