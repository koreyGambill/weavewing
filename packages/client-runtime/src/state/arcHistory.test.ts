import type { GroupHistoryInput, GroupHistoryPage, GroupProjection } from "@weave/contracts";
import { GroupId } from "@weave/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { arcVersion, readArcHistory } from "./arcHistory.ts";

const arcId = GroupId.make("00000000-0000-4000-8000-000000000001");
const input = { initiativeId: arcId, limit: 100 };
type Entry = GroupHistoryPage["entries"][number];
const entry = (sequence: number, run = 1): Entry => ({
  sequence,
  occurredAt: `2026-01-0${run}T00:00:00.000Z`,
  actor: { kind: "user" },
  changes: [],
});

/** The server's side of `groups.history`: the newest first, and where the next page starts. */
const server = () => {
  const history: Array<Entry> = [];
  const asked: Array<number | undefined> = [];
  const page = (limit: number): GroupHistoryPage => {
    const entries = history.toReversed().slice(0, limit);
    return {
      entries,
      nextBeforeSequence: history.length > limit ? entries.at(-1)!.sequence : null,
    };
  };
  return {
    history,
    asked,
    page,
    read: ({ limit }: GroupHistoryInput) =>
      Effect.sync(() => {
        asked.push(limit);
        return page(limit!);
      }),
  };
};

it.effect("shows the same after any series of changes as after a full load, gaps included", () =>
  Effect.gen(function* () {
    const { history, asked, page, read } = server();
    let sequence = 0;
    let held: Option.Option<GroupHistoryPage> = Option.none();
    let state = 11;
    const next = (below: number) => {
      state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
      return Math.floor((state / 2 ** 32) * below);
    };
    for (let turn = 0; turn < 400; turn++) {
      // Mostly one change, now and then many at once, as after a time without a connection.
      // At first one by one, past the hundredth entry, where an earlier page begins to exist.
      const added = turn < 120 ? 1 : [1, 1, 1, 2, 0, 5, 9, 10, 11, 130][next(10)]!;
      // Other arcs change too, so an arc's own sequences have holes.
      for (let n = 0; n < added; n++) history.push(entry((sequence += 1 + next(4))));
      const shown: GroupHistoryPage = yield* readArcHistory(input, held, read);
      expect(shown, `turn ${turn}, ${added} added`).toEqual(page(100));
      held = Option.some(shown);
    }
    const all = asked.filter((limit) => limit === 100).length;
    expect(all).toBeGreaterThan(20);
    expect(asked.length - all).toBeGreaterThan(250);
  }),
);

it.effect("loads everything when the history went back or is another one", () =>
  Effect.gen(function* () {
    const { history, asked, page, read } = server();
    for (let n = 1; n <= 40; n++) history.push(entry(n));
    const held = Option.some(yield* readArcHistory(input, Option.none(), read));
    // A restored database: older, and then going on with the same numbers.
    history.splice(20);
    for (let n = 21; n <= 45; n++) history.push(entry(n, 2));
    asked.length = 0;
    expect(yield* readArcHistory(input, held, read)).toEqual(page(100));
    expect(asked).toEqual([10, 100]);
    history.splice(15);
    expect(yield* readArcHistory(input, held, read)).toEqual(page(100));
  }),
);

it.effect("loads everything when goals now come with their plans, or no longer do", () =>
  Effect.gen(function* () {
    const { history, asked, page, read } = server();
    for (let n = 1; n <= 40; n++) history.push(entry(n));
    let plans = false;
    const answer = (limit: number): GroupHistoryPage => ({
      ...page(limit),
      ...(plans ? { goalPlans: true as const } : {}),
    });
    const readNow = (ask: GroupHistoryInput) => Effect.map(read(ask), () => answer(ask.limit!));
    let held = yield* readArcHistory(input, Option.none(), readNow);
    for (plans of [true, false]) {
      asked.length = 0;
      held = yield* readArcHistory(input, Option.some(held), readNow);
      expect(held).toEqual(answer(100));
      expect(asked).toEqual([10, 100]);
    }
  }),
);

it("changes its version only with the arc, its goals and their threads", () => {
  const uuid = (id: number) => GroupId.make(`00000000-0000-4000-8000-00000000000${id}`);
  const group = (id: number, parent: number | null, updatedAt = "a") => ({
    id: uuid(id),
    parentId: parent === null ? null : uuid(parent),
    kind: parent === null ? "initiative" : "goal",
    order: id,
    updatedAt,
  });
  const projection = (groups: ReadonlyArray<object>, memberships: ReadonlyArray<object> = []) =>
    ({ sequence: 1, groups, memberships }) as unknown as GroupProjection;
  const arc = uuid(1);
  const start = arcVersion(projection([group(1, null), group(2, 1), group(3, null)]), arc);
  expect(arcVersion(projection([group(1, null), group(2, 1), group(3, null, "b")]), arc)).toBe(
    start,
  );
  expect(arcVersion(projection([group(1, null), group(2, 1, "b"), group(3, null)]), arc)).not.toBe(
    start,
  );
  const link = { id: "m1", groupId: uuid(2), updatedAt: "a" };
  expect(
    arcVersion(projection([group(1, null), group(2, 1), group(3, null)], [link]), arc),
  ).not.toBe(start);
  const plans = { ...projection([group(1, null), group(2, 1), group(3, null)]), goalPlans: true };
  expect(arcVersion(plans as GroupProjection, arc)).not.toBe(start);
  expect(arcVersion(null, arc)).toBe("");
});

it("counts a report only for who asks for reports", () => {
  const uuid = (id: number) => GroupId.make(`00000000-0000-4000-8000-00000000000${id}`);
  const after = (reportedSequence: number) =>
    ({
      sequence: 1,
      groups: [
        { id: uuid(1), parentId: null, kind: "initiative", order: 1, updatedAt: "a" },
        {
          id: uuid(2),
          parentId: uuid(1),
          kind: "goal",
          order: 2,
          updatedAt: "a",
          reportedSequence,
        },
      ],
      memberships: [],
    }) as unknown as GroupProjection;
  expect(arcVersion(after(6), uuid(1))).toBe(arcVersion(after(5), uuid(1)));
  expect(arcVersion(after(6), uuid(1), true)).not.toBe(arcVersion(after(5), uuid(1), true));
});
