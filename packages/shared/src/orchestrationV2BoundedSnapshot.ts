import type {
  OrchestrationV2ClientThreadProjection,
  OrchestrationV2CompactNode,
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2ThreadProjection,
} from "@weave/contracts";

import { restoreSnapshotBodies } from "./orchestrationV2DedupedBodies.ts";

function isLocalTimelineRow(
  projection: Pick<OrchestrationV2ThreadProjection, "thread">,
  row: OrchestrationV2ProjectedTurnItem,
): boolean {
  return row.visibility === "local" || row.sourceThreadId === projection.thread.id;
}

export function omitLocalVisibleTurnItems<
  P extends Pick<OrchestrationV2ThreadProjection, "thread" | "visibleTurnItems" | "turnItems">,
>(projection: P): P | null {
  let omitted = 0;
  for (const row of projection.visibleTurnItems) {
    if (!isLocalTimelineRow(projection, row)) continue;
    // Require object identity so row restoration reproduces the exact entry.
    if (projection.turnItems[omitted] !== row.item) return null;
    omitted += 1;
  }
  if (omitted === 0) return null;
  return { ...projection, turnItems: projection.turnItems.slice(omitted) };
}

/** Restore marked snapshots before reducers or caches see them. */
export function restoreLocalVisibleTurnItems<
  P extends Pick<OrchestrationV2ThreadProjection, "thread" | "visibleTurnItems" | "turnItems">,
>(projection: P): P {
  const local = projection.visibleTurnItems
    .filter((row) => isLocalTimelineRow(projection, row))
    .map((row) => row.item);
  if (local.length === 0) return projection;
  return { ...projection, turnItems: [...local, ...projection.turnItems] };
}

/**
 * Undoes the opt-in compactions; bodies carry their own markers, so they need no flag. The nodes
 * stay short: a client has no use for the rest, and an older server's full ones have it as well.
 */
export function boundedSnapshotProjection(snapshot: {
  readonly projection: OrchestrationV2ThreadProjection & {
    readonly compactNodes?: ReadonlyArray<OrchestrationV2CompactNode>;
  };
  readonly turnItemsOmitLocalVisible?: true | undefined;
}): OrchestrationV2ClientThreadProjection {
  const { compactNodes, ...projection } = snapshot.projection;
  return restoreSnapshotBodies<OrchestrationV2ClientThreadProjection>({
    ...(snapshot.turnItemsOmitLocalVisible === true
      ? restoreLocalVisibleTurnItems(projection)
      : projection),
    nodes: compactNodes ?? projection.nodes,
  });
}
