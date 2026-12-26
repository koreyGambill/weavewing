import type {
  OrchestrationV2CompactNode,
  OrchestrationV2ExecutionNode,
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadStreamItem,
} from "@weave/contracts";

import { omitLocalVisibleTurnItems } from "@weave/shared/orchestrationV2BoundedSnapshot";
import { dedupeSnapshotBodies } from "@weave/shared/orchestrationV2DedupedBodies";

import {
  buildBoundedThreadProjection,
  type BoundedProjectionResult,
} from "./threadHistoryPaging.ts";
import {
  capProjectionCheckpointFilesForWire,
  projectProviderThreadsForWire,
  projectProviderTurnsForWire,
  projectRunForWire,
  projectThreadProjectionForWire,
} from "./WireProjection.ts";

export const THREAD_RESUME_MAX_REPLAY_EVENTS = 128;

export const THREAD_RESUME_MAX_REPLAY_ENCODED_BYTES = 1_048_576;

/** Decoded objects and temporary strings exceed stored JSON size, even before wire slimming. */
export const THREAD_RESUME_MAX_RAW_PAYLOAD_BYTES = 1_048_576;

export function isThreadReplayRawPayloadSafe(rawPayloadBytes: number): boolean {
  return rawPayloadBytes <= THREAD_RESUME_MAX_RAW_PAYLOAD_BYTES;
}

export function threadReplayEncodedBytes(
  items: ReadonlyArray<unknown>,
  limit: number = THREAD_RESUME_MAX_REPLAY_ENCODED_BYTES,
): number {
  let total = 0;
  for (const item of items) {
    const encoded = JSON.stringify(item);
    total += Buffer.byteLength(encoded ?? "", "utf8");
    if (total > limit) break;
  }
  return total;
}

type ThreadSnapshotStreamItem = Extract<
  OrchestrationV2ThreadStreamItem,
  { readonly kind: "snapshot" }
>;

const compactNode = (node: OrchestrationV2ExecutionNode): OrchestrationV2CompactNode => ({
  id: node.id,
  runId: node.runId,
  parentNodeId: node.parentNodeId,
  rootNodeId: node.rootNodeId,
  kind: node.kind,
  status: node.status,
  ...(node.runtimeRequestId === null ? {} : { runtimeRequestId: node.runtimeRequestId }),
  ...(node.kind === "root_turn"
    ? { startedAt: node.startedAt, completedAt: node.completedAt }
    : {}),
});

export function boundedSnapshotResponseFields(input: {
  readonly bounded: BoundedProjectionResult;
  readonly compactTurnItems: boolean;
  readonly dedupeBodies: boolean;
  readonly compactIds: boolean;
  readonly compactNodes: boolean;
}) {
  const { bounded } = input;
  const slimmed = projectProviderTurnsForWire(projectProviderThreadsForWire(bounded.projection));
  // Callers project first; a run's approval still never leaves the server if one did not.
  const capped = capProjectionCheckpointFilesForWire({
    ...slimmed,
    runs: slimmed.runs.map(projectRunForWire),
  });
  // Dedupe keeps shared items one object, which the compaction's identity check needs.
  const projection = input.dedupeBodies ? dedupeSnapshotBodies(capped) : capped;
  const compactProjection = input.compactTurnItems ? omitLocalVisibleTurnItems(projection) : null;
  const sent = compactProjection ?? projection;
  return {
    projection: input.compactNodes
      ? { ...sent, nodes: [], compactNodes: sent.nodes.map(compactNode) }
      : sent,
    historyCursor: bounded.historyCursor,
    hasMoreHistory: bounded.hasMoreHistory,
    latestLocalTurnOrdinal: bounded.latestLocalTurnOrdinal,
    ...(compactProjection === null ? {} : { turnItemsOmitLocalVisible: true as const }),
    ...(input.compactIds ? { idTable: true as const } : {}),
  };
}

export function buildBoundedThreadStreamSnapshot(input: {
  readonly snapshotSequence: number;
  readonly projection: OrchestrationV2ThreadProjection;
  readonly compactTurnItems?: boolean;
  readonly dedupeBodies?: boolean;
  readonly compactIds?: boolean;
  readonly compactNodes?: boolean;
}): ThreadSnapshotStreamItem {
  const bounded = buildBoundedThreadProjection({
    snapshotSequence: input.snapshotSequence,
    projection: projectThreadProjectionForWire(input.projection),
  });
  return {
    kind: "snapshot",
    snapshotSequence: input.snapshotSequence,
    ...boundedSnapshotResponseFields({
      bounded,
      compactTurnItems: input.compactTurnItems === true,
      dedupeBodies: input.dedupeBodies === true,
      compactIds: input.compactIds === true,
      compactNodes: input.compactNodes === true,
    }),
  };
}

export type ThreadResumePlan =
  | {
      readonly mode: "replay";
      readonly afterSequence: number;
      readonly throughSequence: number;
    }
  | { readonly mode: "snapshot" };

/** Bound event count and encoded bytes; replace excessive replay with one current snapshot. */
export function decideThreadResume(input: {
  readonly afterSequence: number;
  readonly highWater: number;
  readonly replayEventCount: number;
  readonly replayEncodedBytes: number;
}): ThreadResumePlan {
  if (
    input.afterSequence > input.highWater ||
    input.replayEventCount > THREAD_RESUME_MAX_REPLAY_EVENTS ||
    input.replayEncodedBytes > THREAD_RESUME_MAX_REPLAY_ENCODED_BYTES
  ) {
    return { mode: "snapshot" };
  }
  return {
    mode: "replay",
    afterSequence: input.afterSequence,
    throughSequence: input.highWater,
  };
}
