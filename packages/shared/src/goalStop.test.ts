import { expect, it } from "vite-plus/test";

import { arcStoppedAt, goalStoppedAt, type GoalMember } from "./goalStop.ts";

const at = (minute: number) => `2026-01-01T08:${String(minute).padStart(2, "0")}:00.000Z`;
const STOP = at(30);
/** Stopped at 30, and settled two minutes later. */
const cut: GoalMember = {
  helper: true,
  elsewhere: false,
  joinedAt: at(1),
  live: false,
  endedAt: at(32),
  status: "interrupted",
  stoppedAt: STOP,
};
const other = (over: Partial<GoalMember>): GoalMember => ({
  ...cut,
  status: "completed",
  stoppedAt: null,
  ...over,
});

it.each<[string, readonly GoalMember[], Parameters<typeof goalStoppedAt>[0], string | null]>([
  ["the user stopped its helper", [cut], { status: "active" }, STOP],
  ["another ended before", [cut, other({ endedAt: at(29) })], { status: null }, STOP],
  [
    "another just finished as the stop came",
    [cut, other({ stoppedAt: STOP })],
    { status: null },
    STOP,
  ],
  [
    "its lead answered since",
    [cut, other({ helper: false, endedAt: at(33) })],
    { status: null },
    STOP,
  ],
  ["work was reported before the stop", [cut], { status: null, reportedAt: at(29) }, STOP],
  // The stopped helper takes a moment to settle; what comes meanwhile is after the stop too.
  ["work was reported before it settled", [cut], { status: null, reportedAt: at(31) }, null],
  ["another went on before it settled", [cut, other({ endedAt: at(31) })], { status: null }, null],
  ["a helper works again", [cut, other({ live: true, endedAt: null })], { status: null }, null],
  ["nobody says who stopped it", [{ ...cut, stoppedAt: null }], { status: null }, null],
  ["only a finished helper was marked", [other({ stoppedAt: STOP })], { status: null }, null],
  ["the helper joined after its stop", [{ ...cut, joinedAt: at(31) }], { status: null }, null],
  [
    "a member is elsewhere",
    [cut, other({ elsewhere: true, endedAt: null })],
    { status: null },
    null,
  ],
  ["it is paused itself", [cut], { status: "paused" }, null],
  ["it is done", [cut], { status: "done" }, null],
])("%s", (_, members, goal, expected) => expect(goalStoppedAt(goal, members)).toBe(expected));

it.each<[string, GoalMember, readonly GoalMember[], string | null]>([
  ["the user stopped its lead", { ...cut, helper: false }, [], STOP],
  ["the user stopped its lead and a helper", { ...cut, helper: false }, [cut], STOP],
  ["only a helper was stopped", other({ helper: false }), [cut], null],
  ["its lead goes on", other({ helper: false, live: true, endedAt: null }), [], null],
  ["another thread of it works", { ...cut, helper: false }, [other({ live: true })], null],
  ["an agent stopped its lead", { ...cut, helper: false, stoppedAt: null }, [], null],
])("an arc, when %s", (_, lead, others, expected) =>
  expect(arcStoppedAt({ status: "active" }, lead, others)).toBe(expected),
);
