import type { WorkmapModel, WorkmapThread, WorkmapWorkItem } from "./workmap.logic";

export const WORKMAP_CANVAS = {
  header: 24,
  laneLabelWidth: 132,
  lanePadding: 10,
  threadX: 152,
  threadWidth: 208,
  indent: 16,
  maxIndentDepth: 6,
  nodeHeight: 28,
  itemX: 400,
  itemWidth: 232,
  itemHeight: 24,
  itemPitch: 28,
  rowGap: 8,
  margin: 12,
} as const;

export interface WorkmapCanvasRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface WorkmapCanvasThreadNode extends WorkmapCanvasRect {
  readonly thread: WorkmapThread;
}

export interface WorkmapCanvasItemNode extends WorkmapCanvasRect {
  readonly key: string;
  readonly thread: WorkmapThread;
  readonly item: WorkmapWorkItem;
}

export interface WorkmapCanvasLane {
  readonly key: string;
  readonly title: string;
  readonly muted: boolean;
  readonly y: number;
  readonly height: number;
}

export type WorkmapCanvasEdgeKind = "item" | "subagent" | "waits" | "stalled";

export interface WorkmapCanvasEdge {
  readonly key: string;
  readonly kind: WorkmapCanvasEdgeKind;
  /** An SVG path in canvas coordinates. */
  readonly d: string;
}

export interface WorkmapCanvasLayout {
  readonly width: number;
  readonly height: number;
  readonly lanes: ReadonlyArray<WorkmapCanvasLane>;
  readonly threads: ReadonlyArray<WorkmapCanvasThreadNode>;
  readonly items: ReadonlyArray<WorkmapCanvasItemNode>;
  readonly edges: ReadonlyArray<WorkmapCanvasEdge>;
}

/**
 * Places the map on a fixed grid: one band per lane, one row per thread in list order, its work
 * items stacked beside it. Positions depend only on the model, so the same model always draws
 * the same picture and an item keeps its place while others around it do not change.
 */
export function layoutWorkmapCanvas(model: WorkmapModel): WorkmapCanvasLayout {
  const c = WORKMAP_CANVAS;
  const lanes: WorkmapCanvasLane[] = [];
  const threads: WorkmapCanvasThreadNode[] = [];
  const items: WorkmapCanvasItemNode[] = [];
  const edges: WorkmapCanvasEdge[] = [];
  const nodeByKey = new Map<string, WorkmapCanvasThreadNode>();

  let y = c.header;
  for (const lane of model.lanes) {
    const laneTop = y;
    y += c.lanePadding;
    for (const thread of lane.threads) {
      const rowHeight = Math.max(c.nodeHeight, thread.workItems.length * c.itemPitch - 4);
      // Past this depth a row would have no width left, so deeper rows share one indent.
      const indent = Math.min(thread.depth, c.maxIndentDepth) * c.indent;
      const x = c.threadX + indent;
      const node = {
        thread,
        x,
        y: y + (rowHeight - c.nodeHeight) / 2,
        width: c.threadWidth - indent,
        height: c.nodeHeight,
      };
      threads.push(node);
      nodeByKey.set(thread.key, node);
      const midY = node.y + c.nodeHeight / 2;
      thread.workItems.forEach((item, index) => {
        const itemY = y + index * c.itemPitch;
        const key = `${thread.key}/${item.key}`;
        items.push({
          key,
          thread,
          item,
          x: c.itemX,
          y: itemY,
          width: c.itemWidth,
          height: c.itemHeight,
        });
        const fromX = node.x + node.width;
        const toY = itemY + c.itemHeight / 2;
        edges.push({
          key: `item:${key}`,
          kind: "item",
          d: `M${fromX} ${midY} C${fromX + 16} ${midY} ${c.itemX - 16} ${toY} ${c.itemX} ${toY}`,
        });
      });
      y += rowHeight + c.rowGap;
    }
    y += c.lanePadding - c.rowGap;
    lanes.push({
      key: lane.key,
      title: lane.initiative?.name ?? "Not in an arc",
      muted: lane.initiative === null || lane.initiative.status !== "active",
      y: laneTop,
      height: y - laneTop,
    });
  }

  for (const node of threads) {
    const { thread } = node;
    const parent = thread.parentKey === null ? undefined : nodeByKey.get(thread.parentKey);
    const midY = node.y + c.nodeHeight / 2;
    if (parent) {
      const fromX = parent.x + 8;
      edges.push({
        key: `subagent:${thread.key}`,
        kind: "subagent",
        d: `M${fromX} ${parent.y + parent.height} V${midY} H${node.x}`,
      });
    }
    for (const wait of thread.waits) {
      const target = wait.targetKey === null ? undefined : nodeByKey.get(wait.targetKey);
      if (!target) continue;
      const targetY = target.y + c.nodeHeight / 2;
      const bend = Math.min(node.x, target.x) - 24;
      edges.push({
        key: `wait:${thread.key}->${target.thread.key}`,
        kind: thread.stalled ? "stalled" : "waits",
        d: `M${node.x} ${midY} C${bend} ${midY} ${bend} ${targetY} ${target.x} ${targetY}`,
      });
    }
  }

  return {
    width: c.itemX + c.itemWidth + c.margin,
    height: y + c.margin,
    lanes,
    threads,
    items,
    edges,
  };
}

export function buildThreadFlow(threads: ReadonlyArray<WorkmapThread>, focusKey: string) {
  const byKey = new Map(threads.map((thread) => [thread.key, thread]));
  const focus = byKey.get(focusKey);
  if (!focus) return [];
  const neighbors = new Map(threads.map((thread) => [thread.key, new Set<string>()]));
  for (const thread of threads) {
    const targets = [thread.parentKey, ...thread.waits.map((wait) => wait.targetKey)];
    for (const target of targets) {
      if (target === null || !byKey.has(target)) continue;
      neighbors.get(thread.key)?.add(target);
      neighbors.get(target)?.add(thread.key);
    }
  }
  const levels: WorkmapThread[][] = [[focus]];
  const seen = new Set([focusKey]);
  for (const level of levels) {
    const next = [];
    for (const thread of level) {
      for (const key of neighbors.get(thread.key) ?? []) {
        const related = byKey.get(key);
        if (!related || seen.has(key)) continue;
        seen.add(key);
        next.push(related);
      }
    }
    if (next.length > 0) levels.push(next);
  }
  return levels;
}

export function layoutThreadFlowEdges(threads: ReadonlyArray<WorkmapThread>) {
  const rows = new Map(threads.map((thread, index) => [thread.key, index]));
  const edges = threads.flatMap((thread, row) => {
    const parent = thread.parentKey === null ? undefined : rows.get(thread.parentKey);
    const delegation =
      parent === undefined
        ? []
        : [
            {
              key: `delegation:${thread.key}`,
              kind: "delegation" as const,
              from: parent,
              to: row,
              failing: false,
            },
          ];
    return [
      ...delegation,
      ...thread.waits.flatMap((wait) => {
        const target = wait.targetKey === null ? undefined : rows.get(wait.targetKey);
        return target === undefined
          ? []
          : [
              {
                key: JSON.stringify([thread.key, wait.key]),
                kind: thread.stalled ? ("stalled" as const) : ("wait" as const),
                from: row,
                to: target,
                failing: wait.failing,
              },
            ];
      }),
    ];
  });
  const trackEnds: number[] = [];
  return edges
    .map((edge) => ({
      ...edge,
      first: Math.min(edge.from, edge.to),
      last: Math.max(edge.from, edge.to),
    }))
    .sort((left, right) => left.first - right.first || left.last - right.last)
    .map((edge) => {
      const available = trackEnds.findIndex((end) => end < edge.first);
      const track = available === -1 ? trackEnds.length : available;
      trackEnds[track] = edge.last;
      return { ...edge, track };
    });
}
