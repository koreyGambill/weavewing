import type { OrchestrationV2ContextHandoff, RunId } from "@weave/contracts";

import { isSideChatContextHandoff } from "./ContextHandoffService.ts";

/** How the records a prepared destination took line up with the send's own plan. */
export type AdoptedHandoffMatch =
  | {
      readonly type: "matched";
      /** Each planned record the destination took, by its planned ID. */
      readonly delivered: ReadonlyMap<string, OrchestrationV2ContextHandoff>;
      /** Records outside the plan: earlier runs' records and those preparation created. */
      readonly riding: ReadonlyArray<OrchestrationV2ContextHandoff>;
    }
  | { readonly type: "refused" };

/** Records turn start delivers; a side chat's context and checkpoint summaries go elsewhere. */
const isDeliverable = (handoff: OrchestrationV2ContextHandoff) =>
  !isSideChatContextHandoff(handoff) && handoff.strategy !== "checkpoint_summary";

/**
 * Pairs records a destination took from an earlier plan of a send with the final plan's. The send's
 * own records get fresh IDs per plan, so each pairs one-to-one on everything else it holds; earlier
 * runs' records and preparation's own ride under their IDs. Missing, extra or ambiguous refuses.
 */
export function matchAdoptedHandoffs(input: {
  readonly runId: RunId;
  /** Records in the final plan. */
  readonly planned: ReadonlyArray<OrchestrationV2ContextHandoff>;
  /** Transfers the final plan creates, whose IDs differ between plans. */
  readonly plannedTransferIds: ReadonlySet<string>;
  /** Records the prepared destination took. */
  readonly adopted: ReadonlyArray<OrchestrationV2ContextHandoff>;
  /** Records preparation created itself, such as a retry's delta. */
  readonly createdByPreparation: ReadonlySet<string>;
  /** The thread's records before this send, read under its dispatch lock. */
  readonly existing: ReadonlyMap<string, OrchestrationV2ContextHandoff>;
}): AdoptedHandoffMatch {
  const stableTransferIds = new Set(
    input.planned.flatMap((handoff) =>
      handoff.transferId != null && !input.plannedTransferIds.has(handoff.transferId)
        ? [handoff.transferId]
        : [],
    ),
  );
  const keyOf = (handoff: OrchestrationV2ContextHandoff) =>
    JSON.stringify([
      handoff.strategy,
      handoff.history?.carry !== undefined,
      handoff.fromProviderThreadIds,
      handoff.toProviderThreadId,
      handoff.coveredRunOrdinals,
      handoff.history?.sources ?? null,
      handoff.transferId != null && stableTransferIds.has(handoff.transferId)
        ? handoff.transferId
        : null,
    ]);
  const plannedIds = new Set(input.planned.map((handoff) => handoff.id));
  const delivered = new Map<string, OrchestrationV2ContextHandoff>();
  const riding: Array<OrchestrationV2ContextHandoff> = [];
  const unpaired: Array<OrchestrationV2ContextHandoff> = [];
  for (const handoff of input.adopted) {
    const existing = input.existing.get(handoff.id);
    if (plannedIds.has(handoff.id)) delivered.set(handoff.id, handoff);
    else if (handoff.targetRunId !== input.runId) {
      // An earlier run's record rides only while the thread still holds it undelivered.
      const undelivered =
        existing !== undefined &&
        (existing.delivery === undefined || existing.delivery.status === "pending");
      if (!undelivered) return { type: "refused" };
      riding.push(handoff);
    } else if (input.createdByPreparation.has(handoff.id) && existing === undefined) {
      riding.push(handoff);
    } else unpaired.push(handoff);
  }
  const awaiting = input.planned.filter(
    (handoff) =>
      handoff.targetRunId === input.runId && isDeliverable(handoff) && !delivered.has(handoff.id),
  );
  for (const planned of awaiting) {
    const key = keyOf(planned);
    const twins = awaiting.filter((candidate) => keyOf(candidate) === key);
    const matches = unpaired.filter((candidate) => keyOf(candidate) === key);
    if (twins.length !== 1 || matches.length !== 1) return { type: "refused" };
    delivered.set(planned.id, matches[0]!);
    unpaired.splice(unpaired.indexOf(matches[0]!), 1);
  }
  if (unpaired.length > 0 || (delivered.size === 0 && riding.length === 0)) {
    return { type: "refused" };
  }
  return { type: "matched", delivered, riding };
}
