import type { ArcLine } from "../initiative/arcView.logic";
import { EnvironmentId, type GoalLane, type GoalLaneState } from "@weave/contracts";
import { expect, it } from "vite-plus/test";
import {
  cardsByThread,
  cardSays,
  countsText,
  laneBoard,
  laneKey,
  laneSpan,
  openAtFirst,
  type LaneCard,
} from "./lanes.logic";

const environmentId = EnvironmentId.make("env");
const at = "2026-12-01T00:00:00.000Z";

function card(
  id: string,
  lanes: readonly GoalLane[],
  {
    status = "open",
    note = null,
    linked = false,
    ...state
  }: Partial<Pick<ArcLine, "status" | "note"> & GoalLaneState> & { linked?: boolean } = {},
): LaneCard {
  return {
    key: id,
    environmentId,
    hue: 0,
    goal: { id, name: id, status: lanes.includes("done") ? "done" : "active", updatedAt: at },
    line: { status, note, row: { assignments: linked ? [{ relation: "member" }] : [] } },
    state: { lanes, last: null, unfixed: 0, running: [], roots: [], ...state },
    ...laneSpan(lanes),
  } as unknown as LaneCard;
}
const keys = (cards: readonly LaneCard[]) => cards.map(({ key }) => key);

it("covers lanes next to each other, and keeps to the earlier ones past a gap", () => {
  expect(laneSpan(["review", "build"])).toEqual({ span: { from: 1, to: 2 }, apart: [] });
  expect(laneSpan(["design", "review", "landed"])).toEqual({
    span: { from: 0, to: 0 },
    apart: ["review", "landed"],
  });
  expect(laneSpan([])).toEqual({ span: null, apart: [] });
});

it("joins only the lanes that share a card, and puts what needs someone first", () => {
  const board = laneBoard([
    card("quiet", ["build"]),
    card("wide", ["build", "review"]),
    card("asks", ["build"], { status: "needs you" }),
    card("apart", ["design", "landed"]),
    card("unknown", []),
  ]);
  expect(board.blocks.map(({ from, to, wide }) => [from, to, keys(wide)])).toEqual([
    [0, 0, []],
    [1, 2, ["wide"]],
    [3, 3, []],
    [4, 4, []],
    [5, 5, []],
  ]);
  expect(board.blocks[1]!.columns.map(({ cards }) => keys(cards))).toEqual([["asks", "quiet"], []]);
  expect(keys(board.unknown)).toEqual(["unknown"]);
  expect(countsText(board)).toBe("1 design, 3 build, 1 review, 1 landed, 1 without a stage");
});

it("says what stops a goal, else who is on it, else what came last", () => {
  const running = [{ threadId: "a", kind: "review" }] as unknown as GoalLaneState["running"];
  const last = { kind: "review", result: "failed", at, reported: true } as const;
  const blocked = { kind: "halted", text: "Waits for the shop" } as const;
  const says = (given: Parameters<typeof card>[2]) => cardSays(card("goal", ["review"], given));
  expect(says({ status: "blocked", note: blocked, running, last })).toEqual({
    tone: "bad",
    text: "Waits for the shop",
  });
  expect(says({ running, last })).toEqual({ tone: "work", text: "Being reviewed" });
  expect(says({ last })).toEqual({ tone: "bad", text: "Review found problems", at });
  const text = (kind: "landing" | "implementation", reported: boolean) =>
    says({ last: { kind, at, reported } }).text;
  expect(text("landing", true)).toBe("Landing reported without a result");
  expect(text("implementation", true)).toBe("Built");
  expect(text("implementation", false)).toBe("Build ended without a report");
  expect(says({}).text).toBe("Nobody has started it");
  expect(says({ linked: true }).text).toBe("Its agents have not said how far it is");
});

it("shows a goal under each of the threads that work on it", () => {
  const byThread = cardsByThread([
    card("shared", ["build"], { roots: ["one", "two"] as unknown as GoalLaneState["roots"] }),
    card("alone", ["build"]),
  ]);
  expect([...byThread].map(([key, cards]) => [key, keys(cards)])).toEqual([
    [laneKey(environmentId, "one"), ["shared"]],
    [laneKey(environmentId, "two"), ["shared"]],
  ]);
});

it("opens the first sections that still have work", () => {
  const sections = Array.from({ length: 12 }, (_, index) => ({
    key: String(index),
    cards: [card("goal", index === 0 ? ["done"] : ["build"])],
  }));
  expect([...openAtFirst(sections)]).toEqual(["1", "2", "3", "4", "5", "6", "7", "8"]);
});
