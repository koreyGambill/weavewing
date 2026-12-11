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
  limitLevel,
  moveAccount,
  orderAccounts,
  sidebarLimitReading,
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

it("reads the tightest account-wide window and levels it at 80% and 90% used", () => {
  const tight = { ...session, usedPercent: 92 };
  const scoped = { ...weekly, id: "scoped", usedPercent: 100, modelIds: ["special"] };
  expect(sidebarLimitReading({ checkedAt, windows: [tight, scoped, weekly] })).toEqual({
    window: tight,
    usedPercent: 92,
    level: "critical",
    observedAt: Date.UTC(2026, 10, 19, 15),
    staleAt: Date.UTC(2026, 10, 19, 16),
  });
  expect(sidebarLimitReading({ checkedAt, windows: [scoped] })?.window).toBe(scoped);
  expect([0, 79, 80, 89, 90, 100].map(limitLevel)).toEqual([
    "ok",
    "ok",
    "warning",
    "warning",
    "critical",
    "critical",
  ]);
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
    level: "ok",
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
