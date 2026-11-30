import { createEnvironmentRpcCommand } from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS } from "@t3tools/contracts";

import { connectionAtomRuntime } from "../connection/runtime";

export const threadUpdateAsk = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "mobile:answer:update",
  tag: WS_METHODS.threadUpdateAsk,
});
