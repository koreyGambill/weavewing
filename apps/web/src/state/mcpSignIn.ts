import { WS_METHODS } from "@weave/contracts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "@weave/client-runtime/state/runtime";

import { connectionAtomRuntime } from "../connection/runtime";

/** Which URL servers the environment holds a sign-in for; the server publishes each change. */
export const mcpSignInStatus = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "mcpSignIn:subscribe",
  tag: WS_METHODS.mcpSignInSubscribe,
  idleTtlMs: 0,
});

export const mcpSignInBegin = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "mcpSignIn:begin",
  tag: WS_METHODS.mcpSignInBegin,
});

export const mcpSignInSignOut = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "mcpSignIn:signOut",
  tag: WS_METHODS.mcpSignInSignOut,
});

/** Connects to one server the way an agent would and counts its tools. */
export const mcpServerTest = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "mcpServers:test",
  tag: WS_METHODS.mcpServerTest,
});
