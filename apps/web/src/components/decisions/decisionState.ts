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

export const decisionsRestore = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "Undo withdraw",
  tag: WS_METHODS.decisionsRestore,
});

export const decisionsAuthor = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "Add decision",
  tag: WS_METHODS.decisionsAuthor,
});

export const decisionsRescope = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "Change decision scope",
  tag: WS_METHODS.decisionsRescope,
});

// Other threads confirm and withdraw decisions that reach this one, so the view refreshes.
export const decisionsOverview = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "decisions:overview",
  tag: WS_METHODS.decisionsOverview,
  staleTimeMs: 0,
  idleTtlMs: 0,
  refreshIntervalMs: 5_000,
});

// History's newest page, refreshed like the overview while it is the only page shown.
export const decisionsHistory = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "decisions:history",
  tag: WS_METHODS.decisionsHistory,
  staleTimeMs: 0,
  idleTtlMs: 0,
  refreshIntervalMs: 5_000,
});

// History's pages once the user shows older ones, each read once.
export const decisionsHistoryPage = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "decisions:history-page",
  tag: WS_METHODS.decisionsHistory,
  staleTimeMs: 0,
  idleTtlMs: 0,
});
