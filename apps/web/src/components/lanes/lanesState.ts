import { parseScopedThreadKey } from "@weave/client-runtime/environment";
import { createEnvironmentGuardedRpcQueryAtomFamily } from "@weave/client-runtime/state/runtime";
import { WS_METHODS, type EnvironmentId } from "@weave/contracts";
import * as Schema from "effect/Schema";
import { AsyncResult, Atom } from "effect/reactivity";
import { connectionAtomRuntime } from "../../connection/runtime";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { connectedGroupReadStatesAtom, groupProjectionQueryAtom } from "../../state/groups";
import { environmentThreadShells } from "../../state/threads";
import { threadWorkspaceGet } from "../../state/threadWorkspace";
import { goalPlansOnAtom } from "../initiative/state";
import { lanesRead, lanesVersion } from "./lanes.logic";

const lanesVersionAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const projection = AsyncResult.getOrElse(
      get(groupProjectionQueryAtom(environmentId)),
      () => null,
    );
    return projection
      ? `${get(goalPlansOnAtom(environmentId))} ${lanesVersion(environmentId, projection, get(environmentThreadShells.threadShellsAtom))}`
      : "";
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

/** The lanes of every connected computer. */
export const goalLanesAtom = Atom.make((get) =>
  lanesRead(
    get(connectedGroupReadStatesAtom).flatMap(({ environmentId, state }) =>
      state.kind === "readable"
        ? [{ environmentId, result: get(goalLanesQuery({ environmentId, input: {} })) }]
        : [],
    ),
  ),
);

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
