import { scopeThreadRef } from "@weave/client-runtime/environment";
import {
  USER_TURN_AGES_MAX_THREADS,
  USER_TURN_AGES_MAX_TIMES,
  type EnvironmentId,
  ThreadId,
} from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import { groupTurnAgeRequests, turnAgeKey, turnAgeOf } from "./userTurnAges.logic";

const first = scopeThreadRef("env-a" as EnvironmentId, ThreadId.make("thread-1"));
const second = scopeThreadRef("env-a" as EnvironmentId, ThreadId.make("thread-2"));
const remote = scopeThreadRef("env-b" as EnvironmentId, ThreadId.make("thread-1"));

describe("groupTurnAgeRequests", () => {
  it("makes one sorted read per environment with each thread's times once", () => {
    expect(
      groupTurnAgeRequests([
        { thread: remote, at: "2026-03-01T10:00:00Z" },
        { thread: second, at: "2026-03-01T11:00:00.000Z" },
        { thread: first, at: "2026-03-01T12:00:00.000Z" },
        { thread: first, at: "2026-03-01T10:00:00.000Z" },
        { thread: first, at: "2026-03-01T10:00:00Z" },
      ]),
    ).toEqual([
      [
        "env-a",
        [
          ["thread-1", ["2026-03-01T10:00:00.000Z", "2026-03-01T12:00:00.000Z"]],
          ["thread-2", ["2026-03-01T11:00:00.000Z"]],
        ],
      ],
      ["env-b", [["thread-1", ["2026-03-01T10:00:00.000Z"]]]],
    ]);
  });

  it("asks nothing for a time it does not have", () => {
    expect(
      groupTurnAgeRequests([
        { thread: first, at: null },
        { thread: first, at: undefined },
        { thread: first, at: "soon" },
      ]),
    ).toEqual([]);
  });

  it("keeps each read within what the server accepts, newest times first to stay", () => {
    const times = Array.from({ length: USER_TURN_AGES_MAX_TIMES + 5 }, (_, index) =>
      new Date(Date.UTC(2026, 2, 1, 0, index)).toISOString(),
    );
    const threads = Array.from({ length: USER_TURN_AGES_MAX_THREADS + 5 }, (_, index) =>
      scopeThreadRef(
        "env-a" as EnvironmentId,
        ThreadId.make(`thread-x${String(index).padStart(3, "0")}`),
      ),
    );
    const [group] = groupTurnAgeRequests([
      ...times.map((at) => ({ thread: first, at })),
      ...threads.map((thread) => ({ thread, at: times[0] })),
    ]);
    expect(group?.[1]).toHaveLength(USER_TURN_AGES_MAX_THREADS);
    const busiest = group?.[1].find(([threadId]) => threadId === first.threadId)?.[1];
    expect(busiest).toHaveLength(USER_TURN_AGES_MAX_TIMES);
    expect(busiest?.at(-1)).toBe(times.at(-1));
  });
});

describe("turnAgeOf", () => {
  const ages = new Map([[turnAgeKey(first, "2026-03-01T10:00:00.000Z"), 0]]);

  it("finds an age under the time however the time was written", () => {
    expect(turnAgeOf(ages, first, "2026-03-01T10:00:00Z")).toBe(0);
  });

  it("is null, never zero, where the age is unknown", () => {
    expect(turnAgeOf(ages, second, "2026-03-01T10:00:00Z")).toBeNull();
    expect(turnAgeOf(ages, first, "2026-03-01T11:00:00Z")).toBeNull();
    expect(turnAgeOf(ages, first, null)).toBeNull();
  });
});
