import { EnvironmentId, GroupId, ThreadId } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { WorkmapModel, WorkmapThread } from "./workmap.logic";
import {
  buildThreadFlow,
  layoutThreadFlowEdges,
  layoutWorkmapCanvas,
  WORKMAP_CANVAS,
} from "./workmapCanvas.logic";

const home = EnvironmentId.make("home");

function row(key: string, overrides: Partial<WorkmapThread> = {}): WorkmapThread {
  return {
    key: `home:${key}`,
    ref: { environmentId: home, threadId: ThreadId.make(key) },
    title: key,
    state: "working",
    status: "working",
    live: true,
    lead: false,
    parentKey: null,
    depth: 0,
    workItems: [],
    waits: [],
    waitingSince: null,
    stalled: false,
    openQuestions: 0,
    childCount: 0,
    ...overrides,
  };
}

const items = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    key: `goal:${index}`,
    title: `Goal ${index}`,
    done: false,
    status: "open" as const,
  }));

function model(lanes: WorkmapModel["lanes"]): WorkmapModel {
  return { lanes, stalledCount: 0, hiddenSettledCount: 0 };
}

const ci = {
  key: "home:ci",
  initiative: {
    id: GroupId.make("00000000-0000-4000-8000-000000000001"),
    name: "Faster CI",
    status: "active" as const,
  },
};

describe("layoutWorkmapCanvas", () => {
  it("stacks lanes and rows without overlap, sizing each row to its work items", () => {
    const layout = layoutWorkmapCanvas(
      model([
        {
          ...ci,
          threads: [
            row("lead", { workItems: items(3), childCount: 1 }),
            row("bench", { parentKey: "home:lead", depth: 1 }),
          ],
        },
        {
          key: "no-initiative",
          initiative: null,
          threads: [row("loose", { workItems: items(1) })],
        },
      ]),
    );
    expect(layout.lanes.map(({ title, muted }) => [title, muted])).toEqual([
      ["Faster CI", false],
      ["Not in an arc", true],
    ]);
    const [first, second] = layout.lanes;
    expect(second?.y).toBe((first?.y ?? 0) + (first?.height ?? 0));
    const boxes = [...layout.threads, ...layout.items];
    for (const box of boxes) {
      for (const other of boxes) {
        if (box === other) continue;
        const overlaps =
          box.x < other.x + other.width &&
          other.x < box.x + box.width &&
          box.y < other.y + other.height &&
          other.y < box.y + box.height;
        expect(overlaps, `${JSON.stringify(box)} overlaps ${JSON.stringify(other)}`).toBe(false);
      }
    }
    const bench = layout.threads.find((node) => node.thread.title === "bench");
    expect(bench?.x).toBe(WORKMAP_CANVAS.threadX + WORKMAP_CANVAS.indent);
    expect(layout.items.filter((item) => item.thread.title === "lead")).toHaveLength(3);
    expect(layout.edges.map((edge) => edge.kind).toSorted()).toEqual([
      "item",
      "item",
      "item",
      "item",
      "subagent",
    ]);
    expect(layout.height).toBeGreaterThan((second?.y ?? 0) + (second?.height ?? 0));
  });

  it("draws waits only to threads on the map, red when the waiting thread is stalled", () => {
    const wait = (targetKey: string | null) => ({
      key: targetKey ?? "home:gone",
      targetKey,
      title: null,
      delegated: false,
      failing: false,
    });
    const layout = layoutWorkmapCanvas(
      model([
        {
          ...ci,
          threads: [
            row("calm", { waits: [wait("home:target")], waitingSince: "2026-01-01T00:00:00.000Z" }),
            row("stuck", {
              waits: [wait("home:target"), wait(null)],
              waitingSince: "2026-01-01T00:00:00.000Z",
              stalled: true,
            }),
            row("target"),
          ],
        },
      ]),
    );
    expect(layout.edges.map((edge) => [edge.key, edge.kind])).toEqual([
      ["wait:home:calm->home:target", "waits"],
      ["wait:home:stuck->home:target", "stalled"],
    ]);
  });

  it("keeps a deeply nested thread wide enough to read", () => {
    const layout = layoutWorkmapCanvas(model([{ ...ci, threads: [row("deep", { depth: 40 })] }]));
    expect(layout.threads[0]?.x).toBe(
      WORKMAP_CANVAS.threadX + WORKMAP_CANVAS.maxIndentDepth * WORKMAP_CANVAS.indent,
    );
    expect(layout.threads[0]?.width).toBe(
      WORKMAP_CANVAS.threadWidth - WORKMAP_CANVAS.maxIndentDepth * WORKMAP_CANVAS.indent,
    );
  });

  it("keeps earlier lanes in place when a later lane grows", () => {
    const before = layoutWorkmapCanvas(
      model([
        { ...ci, threads: [row("lead")] },
        { key: "no-initiative", initiative: null, threads: [row("a")] },
      ]),
    );
    const after = layoutWorkmapCanvas(
      model([
        { ...ci, threads: [row("lead")] },
        {
          key: "no-initiative",
          initiative: null,
          threads: [row("a"), row("b", { workItems: items(2) })],
        },
      ]),
    );
    expect(after.threads.slice(0, 2)).toEqual(before.threads);
    expect(after.lanes[0]).toEqual(before.lanes[0]);
  });
});

it("layers an exact thread's real links once, including fan-out and a wait cycle", () => {
  const sharedGoal = items(1);
  const threads = [
    row("parent"),
    row("focus", {
      workItems: sharedGoal,
      parentKey: "home:parent",
      waits: [
        {
          key: "home:blocker",
          targetKey: "home:blocker",
          title: "blocker",
          delegated: false,
          failing: false,
        },
      ],
    }),
    row("helper", { parentKey: "home:focus" }),
    row("peer", { workItems: sharedGoal }),
    row("blocker", {
      waits: [
        {
          key: "home:focus",
          targetKey: "home:focus",
          title: "focus",
          delegated: false,
          failing: false,
        },
      ],
    }),
  ];
  expect(
    buildThreadFlow(threads, "home:focus").map((level) => level.map(({ key }) => key)),
  ).toEqual([["home:focus"], ["home:parent", "home:blocker", "home:helper"]]);
});

it("routes explicit fan-out and fan-in through distinct tracks, including backward and self waits", () => {
  const wait = (targetKey: string) => ({
    key: targetKey,
    targetKey,
    title: null,
    delegated: false,
    failing: false,
  });
  const edges = layoutThreadFlowEdges([
    row("lead", { waits: [wait("home:helper"), wait("home:missing")] }),
    row("helper", { parentKey: "home:lead", waits: [wait("home:lead")], stalled: true }),
    row("second", { parentKey: "home:lead", waits: [wait("home:helper"), wait("home:second")] }),
    row("unrelated"),
  ]);

  expect(edges.map(({ from, to, kind }) => [from, to, kind])).toEqual([
    [0, 1, "wait"],
    [0, 1, "delegation"],
    [1, 0, "stalled"],
    [0, 2, "delegation"],
    [2, 1, "wait"],
    [2, 2, "wait"],
  ]);
  expect(new Set(edges.slice(0, 5).map(({ track }) => track)).size).toBe(5);
});
