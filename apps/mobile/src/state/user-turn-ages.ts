import { createEnvironmentRpcQueryAtomFamily } from "@weave/client-runtime/state/runtime";
import { AuthOrchestrationReadScope, WS_METHODS, type ScopedThreadRef } from "@weave/contracts";
import { Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { turnAgesByTime, turnAgeTimes } from "../features/threads/waiting/turnAges.logic";
import { useEnvironmentQuery } from "./query";
import { useEnvironmentScope } from "./session";
import { environmentThreadShells } from "./threads";

const readUserTurnAges = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "mobile:user-turn-ages",
  tag: WS_METHODS.threadUserTurnAges,
  staleTimeMs: 30_000,
  idleTtlMs: 60_000,
  // A new prompt, a queued turn starting or a rewind changes the counts without a new item.
  refreshTrigger: ({ environmentId, input }) =>
    Atom.make((get) =>
      input.threads
        .map(({ threadId }) => {
          const shell = get(
            environmentThreadShells.quietThreadShellAtom({ environmentId, threadId }),
          );
          return [
            shell?.latestUserAuthoredMessageAt ?? shell?.latestUserMessageAt,
            shell?.latestRun?.runId,
            shell?.latestRun?.status,
            shell?.hasQueuedRun,
          ].join("/");
        })
        .join("|"),
    ),
});

const NO_AGES: ReadonlyMap<string, number> = new Map();

/**
 * How many prompts the user typed in the thread after each of `ats`, read once while mounted.
 * Read an age with `turnAgeOf`; one the server has not answered, or an older server, has none.
 */
export function useThreadUserTurnAges(
  thread: ScopedThreadRef,
  ats: ReadonlyArray<string | null | undefined>,
): ReadonlyMap<string, number> {
  const times = turnAgeTimes(ats);
  const canRead = useEnvironmentScope(thread.environmentId, AuthOrchestrationReadScope);
  const read = useEnvironmentQuery(
    canRead && times.length > 0
      ? readUserTurnAges({
          environmentId: thread.environmentId,
          input: { threads: [{ threadId: thread.threadId, at: times }] },
        })
      : null,
  );
  const turns = read.data?.threads.find(({ threadId }) => threadId === thread.threadId)?.turns;
  return turns === undefined ? NO_AGES : turnAgesByTime(times, turns);
}
