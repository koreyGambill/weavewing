import { WS_METHODS } from "@weave/contracts";
import { createEnvironmentRpcQueryAtomFamily } from "@weave/client-runtime/state/runtime";
import { connectionAtomRuntime } from "../connection/runtime";

export const threadMarksGet = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "threadMarks:get",
  tag: WS_METHODS.threadMarksGet,
  staleTimeMs: 0,
  idleTtlMs: 0,
});
