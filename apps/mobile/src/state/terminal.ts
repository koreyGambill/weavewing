import { useAtomValue } from "@effect/atom-react";
import { AuthTerminalReadScope, type EnvironmentId, type ThreadId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { useEnvironmentScope } from "./session";
import { createTerminalEnvironmentAtoms } from "@t3tools/client-runtime/state/terminal";

import { connectionAtomRuntime } from "../connection/runtime";

export const terminalEnvironment = createTerminalEnvironmentAtoms(connectionAtomRuntime);

const noRunningTerminalsAtom = Atom.make(0);
const runningTerminalsByThreadAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const result = get(terminalEnvironment.metadata({ environmentId, input: null }));
    const counts = new Map<string, number>();
    if (result._tag === "Success") {
      for (const summary of result.value) {
        if (summary.hasRunningSubprocess) {
          counts.set(summary.threadId, (counts.get(summary.threadId) ?? 0) + 1);
        }
      }
    }
    return counts;
  }),
);
const runningTerminalCountAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.family((threadId: ThreadId) =>
    Atom.make((get) => get(runningTerminalsByThreadAtom(environmentId)).get(threadId) ?? 0),
  ),
);

export function useThreadRunningTerminalCount(environmentId: EnvironmentId, threadId: ThreadId) {
  const canRead = useEnvironmentScope(environmentId, AuthTerminalReadScope);
  return useAtomValue(
    canRead ? runningTerminalCountAtom(environmentId)(threadId) : noRunningTerminalsAtom,
  );
}
