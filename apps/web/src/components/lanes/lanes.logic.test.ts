import type { ArcLine } from "../initiative/arcView.logic";
import { EnvironmentId, ThreadId, type GoalLane, type GoalLaneState } from "@weave/contracts";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { expect, it } from "vite-plus/test";
import {
  cardsByThread,
  cardSays,
  countsText,
  foldedCards,
  laneBoard,
  laneKey,
  laneSpan,
  lanesRead,
  lanesVersion,
  openAtFirst,
  worksElsewhere,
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
    members: linked ? [{ environmentId, threadId: "a" }] : [],
    goal: {
      id,
      name: id,
      status: lanes.includes("done") ? "done" : "active",
      updatedAt: at,
      ...(status === "broken" ? { keepChecking: { state: "wrong" } } : {}),
    },
    line: {
      status,
      note,
      row: {},
    },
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

it("puts a finished goal that no longer holds above the other finished ones", () => {
  const board = laneBoard([
    card("well", ["done"]),
    card("broken", ["done"], { status: "broken", note: { kind: "broken" } }),
  ]);
  expect(countsText(board)).toBe("1 done");
  expect(keys(board.blocks.at(-1)!.columns[0]!.cards)).toEqual(["broken", "well"]);
});

it("folds no goal that no longer holds behind a lane's limit", () => {
  const broken = ["one", "two", "three", "four"].map((key) =>
    card(key, ["done"], { status: "broken", note: { kind: "broken" } }),
  );
  expect(keys(foldedCards([...broken, card("well", ["done"])], 3))).toEqual([
    "one",
    "two",
    "three",
    "four",
  ]);
  expect(keys(foldedCards([card("a", ["done"]), card("b", ["done"])], 1))).toEqual(["a"]);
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
  expect(says({ status: "broken", note: { kind: "broken" }, last })).toEqual({
    tone: "bad",
    text: "No longer holds",
  });
  const stopped = { tone: "quiet", text: "Stopped by you", at, mark: "paused" };
  expect(says({ stoppedAt: at, last })).toEqual(stopped);
  expect(says({ stoppedAt: at, status: "blocked", note: blocked }).text).toBe("Waits for the shop");
  const text = (kind: "landing" | "implementation", reported: boolean) =>
    says({ last: { kind, at, reported } }).text;
  expect(text("landing", true)).toBe("Landing reported without a result");
  expect(text("implementation", true)).toBe("Built");
  expect(text("implementation", false)).toBe("Build ended without a report");
  expect(says({}).text).toBe("Nobody has started it");
  expect(says({ linked: true }).text).toBe("Its agents have not said how far it is");
});

it("shows a goal under each of the threads that work on it", () => {
  const byThread = cardsByThread(
    [
      card("shared", ["build"], { roots: ["one", "two"] as unknown as GoalLaneState["roots"] }),
      card("alone", ["build"]),
    ],
    new Map(),
  );
  expect([...byThread].map(([key, cards]) => [key, keys(cards)])).toEqual([
    [laneKey(environmentId, "one"), ["shared"]],
    [laneKey(environmentId, "two"), ["shared"]],
  ]);
});

it("follows helpers to their thread, also on another computer", () => {
  const there = EnvironmentId.make("there");
  const shell = (
    parentThreadId: string | null,
    relationshipToParent: string | null,
    more = {},
  ) => ({
    lineage: { parentThreadId, relationshipToParent },
    ...more,
  });
  const threads = new Map([
    [laneKey(there, "lead"), shell(null, null)],
    [laneKey(there, "helper"), shell("lead", "subagent")],
    [laneKey(there, "fork"), shell("lead", "fork")],
    // Handed over from this computer, so it helps a thread here.
    [
      laneKey(there, "sent"),
      shell(null, null, { delegatedFrom: { environmentId, threadId: "here" } }),
    ],
    [laneKey(environmentId, "here"), shell(null, null)],
  ]) as unknown as Parameters<typeof cardsByThread>[1];
  const remote = (id: string, threadId: string): LaneCard => ({
    ...card(id, ["build"]),
    members: [{ environmentId: there, threadId: ThreadId.make(threadId) }],
  });
  const cards = [
    remote("one", "helper"),
    remote("two", "fork"),
    remote("three", "sent"),
    remote("four", "unseen"),
  ];
  const byThread = cardsByThread(cards, threads);
  expect(keys(byThread.get(laneKey(there, "lead")) ?? [])).toEqual(["one"]);
  expect(keys(byThread.get(laneKey(there, "fork")) ?? [])).toEqual(["two"]);
  expect(keys(byThread.get(laneKey(environmentId, "here")) ?? [])).toEqual(["three"]);
  expect(keys(cards.filter((goal) => worksElsewhere(goal, threads)))).toEqual(["four"]);
});

it("asks for the lanes again when a queued turn starts, and not while it goes on", () => {
  const version = (latestRun: object) =>
    lanesVersion(
      environmentId,
      {
        groups: [],
        memberships: [{ id: "link", updatedAt: at, thread: { environmentId, threadId: "a" } }],
      } as never,
      [
        { environmentId, id: "a", latestRun: { runId: "run", completedAt: null, ...latestRun } },
      ] as never,
    );
  const queued = version({ status: "queued", startedAt: null });
  const preparing = version({ status: "preparing", startedAt: null });
  const running = version({ status: "running", startedAt: at });
  expect(preparing).not.toBe(queued);
  expect(version({ status: "waiting", startedAt: at })).toBe(running);
  expect(version({ status: "completed", startedAt: at, completedAt: at })).not.toBe(running);
});

it("keeps the last answer when a newer one cannot be read, and says so", () => {
  const goal = { goalId: "goal", lanes: ["build"] } as unknown as GoalLaneState;
  const answered = AsyncResult.success({ goals: [goal] });
  const failed = AsyncResult.failureWithPrevious(Cause.fail("offline"), {
    previous: Option.some(answered),
  });
  const read = (result: typeof answered | typeof failed) => lanesRead([{ environmentId, result }]);
  expect(read(answered)).toMatchObject({ lastKnown: [], checking: [], failed: [] });
  expect(read(AsyncResult.waiting(answered))).toMatchObject({
    lastKnown: [],
    checking: [environmentId],
  });
  for (const result of [failed, AsyncResult.waiting(failed)]) {
    const { states, lastKnown, loading } = read(result);
    expect([[...states.values()], lastKnown, loading]).toEqual([[goal], [environmentId], false]);
  }
});

it("opens the first sections that still have work", () => {
  const sections = Array.from({ length: 12 }, (_, index) => ({
    key: String(index),
    cards: [card("goal", index === 0 ? ["done"] : ["build"])],
  }));
  expect([...openAtFirst(sections)]).toEqual(["1", "2", "3", "4", "5", "6", "7", "8"]);
});
