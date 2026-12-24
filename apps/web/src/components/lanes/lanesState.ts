import { parseScopedThreadKey } from "@weave/client-runtime/environment";
import { createEnvironmentGuardedRpcQueryAtomFamily } from "@weave/client-runtime/state/runtime";
import { WS_METHODS, type EnvironmentId, type GoalLaneState } from "@weave/contracts";
import * as Schema from "effect/Schema";
import { AsyncResult, Atom } from "effect/reactivity";
import { connectionAtomRuntime } from "../../connection/runtime";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { connectedGroupReadStatesAtom, groupProjectionQueryAtom } from "../../state/groups";
import { environmentThreadShells } from "../../state/threads";
import { threadWorkspaceGet } from "../../state/threadWorkspace";
import { laneKey } from "./lanes.logic";

/**
 * Changes when a goal or its links do, or when a turn of a linked thread starts or ends. What an
 * agent does within a turn moves no goal, so it asks for nothing.
 */
const lanesVersionAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const projection = AsyncResult.getOrElse(
      get(groupProjectionQueryAtom(environmentId)),
      () => null,
    );
    if (!projection) return "";
    const linked = new Set(
      projection.memberships.flatMap(({ thread }) =>
        thread.environmentId === environmentId ? [thread.threadId] : [],
      ),
    );
    return [
      ...projection.groups.map(
        ({ id, updatedAt, reportedSequence }) => `${id} ${updatedAt} ${reportedSequence}`,
      ),
      ...projection.memberships.map(({ id, updatedAt }) => `${id} ${updatedAt}`),
      ...get(environmentThreadShells.threadShellsAtom).flatMap((thread) =>
        thread.latestRun && thread.environmentId === environmentId && linked.has(thread.id)
          ? [`${thread.latestRun.runId} ${thread.latestRun.completedAt === null}`]
          : [],
      ),
    ].join();
  }),
);

/** Where each goal of a computer is, worked out by its server in one answer. */
export const goalLanesQuery = createEnvironmentGuardedRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "groups:goal-lanes",
  tag: WS_METHODS.groupsGoalLanes,
  staleTimeMs: 0,
  // Opened again, the lanes stand there at once and change when the new answer comes.
  idleTtlMs: 5 * 60_000,
  refreshTrigger: ({ environmentId }) => lanesVersionAtom(environmentId),
});

/**
 * Holds a thread's questions for a while after its card has gone. Without them a card opens one line
 * shorter and grows, which moves the cards below while the page returns to where it was.
 */
export const heldQuestionsAtom = Atom.family((key: string) => {
  const { environmentId, threadId } = parseScopedThreadKey(key)!;
  return Atom.make((get) => get(threadWorkspaceGet({ environmentId, input: { threadId } }))).pipe(
    Atom.setIdleTTL(5 * 60_000),
  );
});

export interface GoalLanesRead {
  readonly states: ReadonlyMap<string, GoalLaneState>;
  /** Computers whose first answer is still on its way. */
  readonly loading: boolean;
  /** Computers that did not answer, such as those with an older Weavewing. */
  readonly failed: readonly EnvironmentId[];
}

/** The lanes of every connected computer. */
export const goalLanesAtom = Atom.make((get): GoalLanesRead => {
  const states = new Map<string, GoalLaneState>();
  const failed: EnvironmentId[] = [];
  let loading = false;
  for (const { environmentId, state } of get(connectedGroupReadStatesAtom)) {
    if (state.kind !== "readable") continue;
    const result = get(goalLanesQuery({ environmentId, input: {} }));
    const answer = AsyncResult.getOrElse(result, () => null);
    for (const goal of answer?.goals ?? []) states.set(laneKey(environmentId, goal.goalId), goal);
    if (answer !== null) continue;
    if (AsyncResult.isFailure(result) && !result.waiting) failed.push(environmentId);
    else loading = true;
  }
  return { states, loading, failed };
});

export const LANE_VIEWS = [
  { id: "arcs", name: "By arc" },
  { id: "goals", name: "All goals" },
  { id: "threads", name: "By thread" },
] as const;
export type LaneView = (typeof LANE_VIEWS)[number]["id"];

const LanesChoice = Schema.Struct({
  /** Whether the Arc tab shows its list or the lanes. */
  shows: Schema.Literals(["list", "lanes"]),
  view: Schema.Literals(["arcs", "goals", "threads"]),
  /** What someone opened or folded, by arc or thread; anything else is as it is at first. */
  open: Schema.Record(Schema.String, Schema.Boolean),
});
const FIRST_CHOICE: typeof LanesChoice.Type = { shows: "list", view: "arcs", open: {} };

export const useLanesChoice = () => useLocalStorage("weave:arc-lanes", FIRST_CHOICE, LanesChoice);
