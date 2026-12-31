import { ORCHESTRATION_V2_WS_METHODS } from "@weave/contracts";
import { createOrchestrationEnvironmentAtoms } from "@weave/client-runtime/state/orchestration";
import { createEnvironmentRpcCommand } from "@weave/client-runtime/state/runtime";

import { connectionAtomRuntime } from "../connection/runtime";
import { environmentShell } from "./shell";

export const orchestrationEnvironment = createOrchestrationEnvironmentAtoms(connectionAtomRuntime, {
  shellState: environmentShell.stateValueAtom,
});

/** The threads that share a thread's root, with the finished helpers the shell leaves out. */
export const threadFamilyCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:orchestration:thread-family-read",
  tag: ORCHESTRATION_V2_WS_METHODS.getThreadFamily,
});

export const threadTitlesRead = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:orchestration:thread-titles-read",
  tag: ORCHESTRATION_V2_WS_METHODS.getThreadTitles,
});
