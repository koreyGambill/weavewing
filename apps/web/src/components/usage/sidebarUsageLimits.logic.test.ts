import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageWindow,
} from "@weave/contracts";
import {
  collectLimitAccounts,
  type LimitAccount,
  type LimitPresentations,
} from "@weave/shared/usageLimits";
import { expect, it } from "vite-plus/test";

import {
  isPinned,
  addLimitStep,
  DEFAULT_LIMIT_STEPS,
  limitStepColor,
  limitStepFor,
  limitSteps,
  MAX_LIMIT_STEPS,
  updateLimitStep,
  moveAccount,
  orderAccounts,
  sidebarLimitReading,
  sortLimitSteps,
  paceReading,
  limitPercent,
  togglePin,
} from "./sidebarUsageLimits.logic";

const checkedAt = "2026-11-19T15:00:00Z";
const session: ServerProviderUsageWindow = {
  id: "session",
  kind: "session",
  label: "Session",
  usedPercent: 10,
};
const weekly: ServerProviderUsageWindow = {
  id: "weekly",
  kind: "weekly",
  label: "Weekly",
  usedPercent: 75,
};

it("reads the tightest account-wide window", () => {
  const tight = { ...session, usedPercent: 92 };
  const scoped = { ...weekly, id: "scoped", usedPercent: 100, modelIds: ["special"] };
  expect(sidebarLimitReading({ checkedAt, windows: [tight, scoped, weekly] })).toEqual({
    window: tight,
    usedPercent: 92,
    observedAt: Date.UTC(2026, 10, 19, 15),
    staleAt: Date.UTC(2026, 10, 19, 16),
  });
  expect(sidebarLimitReading({ checkedAt, windows: [scoped] })?.window).toBe(scoped);
});

it("withholds readings when their timestamp is invalid or no windows can be shown", () => {
  expect(sidebarLimitReading({ checkedAt: "invalid", windows: [weekly] })).toBeNull();
  expect(sidebarLimitReading({ checkedAt, windows: [] })).toBeNull();
  expect(
    sidebarLimitReading({ checkedAt, windows: [], unavailable: { reason: "probeFailed" } }),
  ).toBeNull();
  expect(
    sidebarLimitReading({ checkedAt, windows: [weekly], unavailable: { reason: "unsupported" } }),
  ).toBeNull();
  expect(
    sidebarLimitReading({ checkedAt, windows: [weekly], unavailable: { reason: "probeFailed" } }),
  ).toEqual({
    window: weekly,
    usedPercent: 75,
    observedAt: Date.UTC(2026, 10, 19, 15),
    staleAt: Date.UTC(2026, 10, 19, 16),
  });
});

it("pins every account until the first choice, then only the chosen ones", () => {
  const accounts = [{ key: "a" }, { key: "b" }] as unknown as ReadonlyArray<LimitAccount>;
  expect(isPinned(null, "new")).toBe(true);
  const unpinned = togglePin(null, "b", accounts);
  expect(unpinned).toEqual({ pinned: ["a"] });
  expect(isPinned(unpinned, "new")).toBe(false);
  expect(togglePin(unpinned, "b", accounts)).toEqual({ pinned: ["a", "b"] });
});

it("orders accounts by the saved order, keeping unnamed accounts after it and pins intact", () => {
  const accounts = [
    { key: "a" },
    { key: "b" },
    { key: "c" },
  ] as unknown as ReadonlyArray<LimitAccount>;
  const keys = (pins: Parameters<typeof orderAccounts>[0]) =>
    orderAccounts(pins, accounts).map((account) => account.key);
  // Values saved before order existed keep the accounts' own order.
  expect(keys(null)).toEqual(["a", "b", "c"]);
  expect(keys({ pinned: ["b"] })).toEqual(["a", "b", "c"]);

  const moved = moveAccount({ pinned: ["a", "c"] }, accounts, "c", 0);
  expect(moved).toEqual({ pinned: ["a", "c"], order: ["c", "a", "b"] });
  expect(keys(moved)).toEqual(["c", "a", "b"]);
  expect(keys(moveAccount(moved, accounts, "c", 1))).toEqual(["a", "c", "b"]);
  expect(keys({ order: ["b"] })).toEqual(["b", "a", "c"]);
  // Reordering before any pin choice still shows every account.
  expect(isPinned(moveAccount(null, accounts, "b", 0), "c")).toBe(true);
  expect(togglePin(moved, "a", accounts)).toEqual({ pinned: ["c"], order: ["c", "a", "b"] });
});

it("colours by the highest step reached, with defaults for settings saved without steps", () => {
  // Settings saved before steps existed, or never saved, colour by the defaults.
  for (const pins of [null, { pinned: ["a"] }]) expect(limitSteps(pins)).toBe(DEFAULT_LIMIT_STEPS);
  expect(
    [0, 49, 50, 74, 75, 77, 89, 90, 95].map(
      (used) => limitStepFor(used, DEFAULT_LIMIT_STEPS)?.color ?? null,
    ),
  ).toEqual([null, null, "Yellow", "Yellow", "Orange", "Orange", "Orange", "Red", "Red"]);
  // Steps apply by percentage, whatever order they were saved in, and none means base colour.
  expect(limitStepFor(80, DEFAULT_LIMIT_STEPS.toReversed())?.color).toBe("Orange");
  expect(limitStepFor(100, limitSteps({ steps: [] }))).toBeNull();
  expect(limitStepColor({ usedPercent: 50, color: "Yellow" })).toBe("light-dark(#8a7010, #f5df79)");
  expect(limitStepColor({ usedPercent: 50, color: "Not a palette colour" })).toBeNull();
});

it("adds steps up to the cap and clamps edited percentages", () => {
  let steps = addLimitStep([]);
  expect(steps).toEqual([{ usedPercent: 50, color: "Blue" }]);
  while (steps.length < MAX_LIMIT_STEPS + 2) {
    const next = addLimitStep(steps);
    if (next === steps) break;
    steps = next;
  }
  expect(steps).toHaveLength(MAX_LIMIT_STEPS);
  expect(new Set(steps.map((step) => step.color)).size).toBe(MAX_LIMIT_STEPS);
  expect(steps.at(-1)?.usedPercent).toBe(95);
  expect(addLimitStep(DEFAULT_LIMIT_STEPS).at(-1)).toEqual({ usedPercent: 95, color: "Blue" });
  expect(updateLimitStep(DEFAULT_LIMIT_STEPS, 1, { usedPercent: 140.4 })[1]).toEqual({
    usedPercent: 100,
    color: "Orange",
  });
  expect(updateLimitStep(DEFAULT_LIMIT_STEPS, 0, { color: "Teal" })[0]).toEqual({
    usedPercent: 50,
    color: "Teal",
  });
});

function duplicateReadings(
  first: ServerProvider["usageLimits"],
  second: ServerProvider["usageLimits"],
) {
  const provider: ServerProvider = {
    instanceId: ProviderInstanceId.make("codex"),
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated", email: "account@example.com" },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
  };
  const presentations: LimitPresentations = new Map(
    [first, second].map((usageLimits, index) => [
      EnvironmentId.make(`fixture-${index}`),
      {
        entry: { target: { label: `Fixture ${index}` } },
        serverConfig: { providers: [{ ...provider, usageLimits }] },
      },
    ]),
  );
  return collectLimitAccounts(presentations, {
    includeUnavailable: true,
    preferWindowObservation: true,
  }).map(({ limits }) => sidebarLimitReading(limits));
}

it("prefers a valid duplicate reading over an earlier invalid reading", () => {
  expect(
    duplicateReadings(
      { checkedAt: "invalid", windows: [weekly] },
      { checkedAt, windows: [weekly] },
    ),
  ).toMatchObject([{ window: weekly, staleAt: Date.UTC(2026, 10, 19, 16) }]);
});

it("uses the newest weekly observation even when another report has a later session update", () => {
  const earlierWeekly = { ...weekly, observedAt: "2026-11-19T13:00:00Z" };
  const newerWeekly = { ...weekly, usedPercent: 90, observedAt: "2026-11-19T14:00:00Z" };
  expect(sidebarLimitReading({ checkedAt, windows: [session, earlierWeekly] })?.staleAt).toBe(
    Date.UTC(2026, 10, 19, 14),
  );
  expect(
    duplicateReadings(
      { checkedAt, windows: [session, earlierWeekly] },
      { checkedAt: "2026-11-19T14:00:00Z", windows: [newerWeekly] },
    ),
  ).toMatchObject([{ window: newerWeekly, staleAt: Date.UTC(2026, 10, 19, 15) }]);
});

it("orders colour steps from the lowest share used, keeping equal steps in place", () => {
  expect(
    sortLimitSteps([
      { usedPercent: 90, color: "Red" },
      { usedPercent: 60, color: "Teal" },
      { usedPercent: 60, color: "Blue" },
      { usedPercent: 50, color: "Yellow" },
    ]),
  ).toEqual([
    { usedPercent: 50, color: "Yellow" },
    { usedPercent: 60, color: "Teal" },
    { usedPercent: 60, color: "Blue" },
    { usedPercent: 90, color: "Red" },
  ]);
});

it("rounds a limit after inverting it, so used and left agree with every surface", () => {
  expect(limitPercent(89.5, "used")).toBe(90);
  expect(limitPercent(89.5, "left")).toBe(11);
  expect(limitPercent(120, "left")).toBe(0);
});

it("sets a limit against its window and advises speeding up or slowing down", () => {
  const at = Date.parse("2026-11-19T16:30:00Z");
  const reading = (usedPercent: number) =>
    sidebarLimitReading({
      checkedAt: "2026-11-19T16:30:00Z",
      windows: [
        {
          id: "weekly",
          kind: "weekly",
          label: "Weekly",
          usedPercent,
          resetsAt: "2026-11-24T16:30:00Z",
          windowDurationMins: 7 * 24 * 60,
        },
      ],
    })!;
  expect(paceReading(reading(20), "left", at)).toEqual({
    usage: 80,
    window: 71,
    advice: "speedUp",
  });
  expect(paceReading(reading(30), "used", at)).toEqual({ usage: 30, window: 29, advice: "steady" });
  expect(paceReading(reading(60), "left", at)?.advice).toBe("slowDown");
  const unclocked = sidebarLimitReading({
    checkedAt: "2026-11-19T16:30:00Z",
    windows: [{ id: "weekly", kind: "weekly", label: "Weekly", usedPercent: 60 }],
  })!;
  expect(paceReading(unclocked, "left", at)).toBeNull();
});
