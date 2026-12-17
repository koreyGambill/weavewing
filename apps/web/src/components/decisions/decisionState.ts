import { scopeThreadRef } from "@weave/client-runtime/environment";
import { WS_METHODS, type Decision, type EnvironmentId } from "@weave/contracts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@weave/client-runtime/state/runtime";
import * as Effect from "effect/Effect";
import type { AtomRegistry } from "effect/reactivity";
import { connectionAtomRuntime } from "../../connection/runtime";
import { threadRunSignal } from "../../state/threadRunSignal";
import { settleDecisionFocusRequest } from "./decisionReveal";

/**
 * The decisions a thread recorded, which its chat cards, the Waiting strip and the Decisions
 * panel share. It reads on mount, when the thread's run starts or ends, while it runs, and when
 * this client changes a decision, never on a timer for an idle chat.
 */
export const decisionsList = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "decisions:list",
  tag: WS_METHODS.decisionsList,
  staleTimeMs: 0,
  idleTtlMs: 0,
  refreshTrigger: ({ environmentId, input }) => threadRunSignal(environmentId, input.threadId),
});

/**
 * A changed decision refreshes every view of its thread's decisions, so the chat, the Waiting
 * strip and the Decisions panel agree, and no surface still asks to show it awaiting.
 */
const changed = (
  target: { readonly environmentId: EnvironmentId },
  registry: AtomRegistry.AtomRegistry,
  decision: Decision,
) =>
  Effect.sync(() => {
    const { environmentId } = target;
    const { threadId } = decision.source;
    const input = { threadId };
    registry.refresh(decisionsList({ environmentId, input }));
    registry.refresh(decisionsOverview({ environmentId, input }));
    registry.refresh(decisionsHistory({ environmentId, input }));
    if (decision.state !== "awaiting")
      settleDecisionFocusRequest(scopeThreadRef(environmentId, threadId), decision.id);
  });

export const decisionsConfirm = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "Confirm decision",
  tag: WS_METHODS.decisionsConfirm,
  onSuccess: changed,
});

export const decisionsCorrect = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "Edit decision",
  tag: WS_METHODS.decisionsCorrect,
  onSuccess: changed,
});

export const decisionsDiscard = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "Discard decision",
  tag: WS_METHODS.decisionsDiscard,
  onSuccess: changed,
});

export const decisionsWithdraw = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "Withdraw decision",
  tag: WS_METHODS.decisionsWithdraw,
  onSuccess: changed,
});

export const decisionsRestore = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "Undo withdraw",
  tag: WS_METHODS.decisionsRestore,
  onSuccess: changed,
});

export const decisionsAuthor = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "Add decision",
  tag: WS_METHODS.decisionsAuthor,
  onSuccess: changed,
});

export const decisionsRescope = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "Change decision scope",
  tag: WS_METHODS.decisionsRescope,
  onSuccess: changed,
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
