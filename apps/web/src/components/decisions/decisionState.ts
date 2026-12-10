import { WS_METHODS } from "@weave/contracts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@weave/client-runtime/state/runtime";
import { connectionAtomRuntime } from "../../connection/runtime";

// Agents record decisions from their own turns, so the list refreshes while a card is on screen.
export const decisionsList = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "decisions:list",
  tag: WS_METHODS.decisionsList,
  staleTimeMs: 0,
  idleTtlMs: 0,
  refreshIntervalMs: 5_000,
});

export const decisionsConfirm = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "Confirm decision",
  tag: WS_METHODS.decisionsConfirm,
});

export const decisionsCorrect = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "Correct decision",
  tag: WS_METHODS.decisionsCorrect,
});

export const decisionsDiscard = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "Discard decision",
  tag: WS_METHODS.decisionsDiscard,
});

export const decisionsWithdraw = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "Withdraw decision",
  tag: WS_METHODS.decisionsWithdraw,
});
