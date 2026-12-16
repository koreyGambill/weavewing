import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@weave/client-runtime/state/runtime";
import { WS_METHODS } from "@weave/contracts";

import { connectionAtomRuntime } from "../connection/runtime";

// Agents record decisions from their own turns, so the list refreshes while a card is on screen.
export const decisionsList = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "mobile:decisions:list",
  tag: WS_METHODS.decisionsList,
  staleTimeMs: 0,
  idleTtlMs: 0,
  refreshIntervalMs: 5_000,
});

export const decisionsConfirm = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "mobile:decisions:confirm",
  tag: WS_METHODS.decisionsConfirm,
});

export const decisionsCorrect = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "mobile:decisions:correct",
  tag: WS_METHODS.decisionsCorrect,
});

export const decisionsDiscard = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "mobile:decisions:discard",
  tag: WS_METHODS.decisionsDiscard,
});

export const decisionsWithdraw = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "mobile:decisions:withdraw",
  tag: WS_METHODS.decisionsWithdraw,
});

// What applies to a thread, including decisions and record entries other threads scoped to its
// project or everywhere; those change from other threads, so it refreshes like the list.
export const decisionsOverview = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "mobile:decisions:overview",
  tag: WS_METHODS.decisionsOverview,
  staleTimeMs: 0,
  idleTtlMs: 0,
  refreshIntervalMs: 5_000,
});
