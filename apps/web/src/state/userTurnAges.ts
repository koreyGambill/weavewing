import { useAtomValue } from "@effect/atom-react";
import { createEnvironmentRpcQueryAtomFamily } from "@weave/client-runtime/state/runtime";
import { WS_METHODS } from "@weave/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { environmentThreadShells } from "./threads";
import {
  groupTurnAgeRequests,
  turnAgeKey,
  type TurnAgeGroup,
  type TurnAgeRequest,
} from "./userTurnAges.logic";

const userTurnAgesRead = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "turn-ages",
  tag: WS_METHODS.threadUserTurnAges,
  staleTimeMs: 30_000,
  idleTtlMs: 60_000,
  // Starting a queued turn or rewinding a run can change the count without a new message.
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
            shell?.latestRun?.startedAt,
            shell?.hasQueuedRun,
            shell?.runtime?.activeRunId,
            // Consecutive rewinds can leave the same rolled-back run last. Ignore item
            // counts during normal streaming, when every tool output could change them.
            shell?.latestRun?.status === "rolled_back" ? shell.visibleItemCount : null,
          ].join("/");
        })
        .join("|"),
    ),
});

const NO_AGES: ReadonlyMap<string, number> = new Map();
const EMPTY_AGES_ATOM = Atom.make(NO_AGES);

const turnAgesAtomFamily = Atom.family((key: string) => {
  const groups = JSON.parse(key) as ReadonlyArray<TurnAgeGroup>;
  let previous = NO_AGES;
  return Atom.make((get) => {
    const ages = new Map<string, number>();
    for (const [environmentId, threads] of groups) {
      const read = Option.getOrUndefined(
        AsyncResult.value(
          get(
            userTurnAgesRead({
              environmentId,
              input: { threads: threads.map(([threadId, at]) => ({ threadId, at })) },
            }),
          ),
        ),
      );
      for (const { threadId, turns } of read?.threads ?? []) {
        const times = threads.find(([id]) => id === threadId)?.[1] ?? [];
        turns.forEach((count, index) => {
          const at = times[index];
          if (count !== null && at !== undefined)
            ages.set(turnAgeKey({ environmentId, threadId }, at), count);
        });
      }
    }
    // Keeps one map while no age changed, so rows that read it do not re-render.
    if (ages.size === previous.size && [...ages].every(([at, count]) => previous.get(at) === count))
      return previous;
    previous = ages;
    return ages;
  });
});

/**
 * How many prompts the user typed after each requested time, by `turnAgeKey`, from one read per
 * environment. A time the server has not answered for is missing, never zero. Read an age with
 * `turnAgeOf`.
 */
export function useUserTurnAges(
  requests: ReadonlyArray<TurnAgeRequest>,
): ReadonlyMap<string, number> {
  const groups = groupTurnAgeRequests(requests);
  return useAtomValue(
    groups.length === 0 ? EMPTY_AGES_ATOM : turnAgesAtomFamily(JSON.stringify(groups)),
  );
}
