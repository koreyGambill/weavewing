import type { ThroughputSummary } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  MANUAL_REFRESH_MIN_MS,
  STALE_AFTER_MS,
  canRefreshManually,
  createVisibleRefresher,
  gatesWindowLabel,
  isStale,
  landingsNote,
  throughputHeadline,
  throughputQueryEnabled,
  waitedOverFiveMinutes,
} from "./throughput.logic";

const AT = 1_000;
const missing = (detail: string) =>
  ({ status: "not-measured", measuredAt: AT, source: "s", reason: "missing", detail }) as const;

function summary(overrides: Partial<ThroughputSummary> = {}): ThroughputSummary {
  return {
    generatedAt: AT,
    machine: {
      status: "measured",
      measuredAt: AT,
      source: "This machine",
      data: { cores: 16, load1: 18.4, load5: 15, load15: 12, busyCores: 15.2 },
    },
    scheduler: {
      status: "measured",
      measuredAt: AT,
      source: "Sparkwing queue",
      data: {
        capacityCores: 16,
        heldCores: 4,
        admittedCores: 4.4,
        admittedMeasured: true,
        externalCores: 10.8,
        waiting: 2,
      },
    },
    cpuShare: {
      status: "measured",
      measuredAt: AT,
      source: "Sparkwing estimate",
      data: { share: 0.71, admittedCores: 4.4, externalCores: 10.8 },
    },
    gates: missing("g"),
    landings: missing("l"),
    controllerCpu: missing("c"),
    dispatch: missing("d"),
    controllerLatency15m: missing("c"),
    controllerLatency24h: missing("c"),
    ...overrides,
  };
}

describe("throughputHeadline", () => {
  it("states the load against the cores and Sparkwing's own estimate of the outside share", () => {
    expect(throughputHeadline(summary())).toBe(
      "Over its cores: load 18.4 on 16; Sparkwing estimates 71% of CPU outside the scheduler.",
    );
    const machine = summary().machine;
    if (machine.status !== "measured") throw new Error("fixture");
    expect(
      throughputHeadline(
        summary({ machine: { ...machine, data: { ...machine.data, load1: 9.7 } } }),
      ),
    ).toBe("Load 9.7 on 16 cores; Sparkwing estimates 71% of CPU outside the scheduler.");
  });

  it("leaves out a share Sparkwing could not estimate rather than showing a number", () => {
    expect(throughputHeadline(summary({ cpuShare: missing("Not every job is sampled.") }))).toBe(
      "Over its cores: load 18.4 on 16.",
    );
    expect(throughputHeadline(summary({ machine: missing("Windows reports no load.") }))).toBe(
      "Machine load is not measured: Windows reports no load.",
    );
  });
});

describe("waitedOverFiveMinutes", () => {
  const gates = {
    windowMs: 86_400_000,
    admitted: 900,
    waitSamples: 900,
    waitP50Ms: 11_000,
    waitP90Ms: 600_000,
    waitedOver5Min: 190,
    finished: 898,
    runP50Ms: 52_000,
    runP90Ms: 720_000,
    truncated: false,
  };

  it("names the wait-reporting denominator and warns only above the threshold", () => {
    expect(waitedOverFiveMinutes(gates)).toEqual({
      value: "190",
      note: "21% of 900 jobs reporting a wait",
      alert: true,
    });
    expect(waitedOverFiveMinutes({ ...gates, waitSamples: 500, waitedOver5Min: 100 })).toEqual({
      value: "100",
      note: "20% of 500 jobs reporting a wait",
      alert: true,
    });
    expect(waitedOverFiveMinutes({ ...gates, waitSamples: 1, waitedOver5Min: 0 })).toEqual({
      value: "0",
      note: "0% of 1 job reporting a wait",
      alert: false,
    });
    expect(waitedOverFiveMinutes({ ...gates, waitedOver5Min: 45 }).alert).toBe(false);
    expect(waitedOverFiveMinutes({ ...gates, waitSamples: 0, waitedOver5Min: 0 })).toEqual({
      value: "0",
      note: "no waits reported",
      alert: false,
    });
  });
});

it("marks a section stale when it was old at answer time", () => {
  expect(isStale({ measuredAt: 0 }, STALE_AFTER_MS)).toBe(false);
  expect(isStale({ measuredAt: 0 }, STALE_AFTER_MS + 1)).toBe(true);
});

describe("the summary query", () => {
  it("holds no query while the page is hidden, including a view mounted hidden", () => {
    expect(throughputQueryEnabled({ permitted: true, visible: true, environmentId: "e" })).toBe(
      true,
    );
    expect(throughputQueryEnabled({ permitted: true, visible: false, environmentId: "e" })).toBe(
      false,
    );
    expect(throughputQueryEnabled({ permitted: false, visible: true, environmentId: "e" })).toBe(
      false,
    );
    expect(throughputQueryEnabled({ permitted: true, visible: true, environmentId: null })).toBe(
      false,
    );
  });

  it("lets a manual refresh run at most every few seconds", () => {
    expect(canRefreshManually(null, 0)).toBe(true);
    expect(canRefreshManually(1_000, 1_000 + MANUAL_REFRESH_MIN_MS - 1)).toBe(false);
    expect(canRefreshManually(1_000, 1_000 + MANUAL_REFRESH_MIN_MS)).toBe(true);
  });
});

describe("landingsNote", () => {
  const landings = {
    projectTitle: "Weavewing",
    branch: "main",
    perHour: [],
    perDay: [],
    lastUpdateAt: AT,
    measuredSince: 0,
  };

  it("names what it counts and when a fetch can fold landings together", () => {
    expect(landingsNote({ ...landings, byPush: 14, byFetch: 1, byOther: 0 })).toBe(
      "Updates of main recorded by this checkout: 14 at push time, 1 by fetch. A fetch can hold several landings, so the count can be low.",
    );
    expect(landingsNote({ ...landings, byPush: 14, byFetch: 0, byOther: 2 })).toBe(
      "Updates of main recorded by this checkout: 14 at push time, 0 by fetch, 2 other.",
    );
  });

  it("says so when every landing was pushed from somewhere else", () => {
    expect(landingsNote({ ...landings, byPush: 0, byFetch: 3, byOther: 0 })).toContain(
      "This checkout pushed none of them",
    );
  });
});

it("gives the real span of a capped journal read", () => {
  expect(gatesWindowLabel({ windowMs: 86_400_000, truncated: false })).toBe("last 24 h");
  expect(gatesWindowLabel({ windowMs: 5.5 * 3_600_000, truncated: true })).toBe(
    "last 5.5 h only: the journal read stopped at its record limit",
  );
});

describe("createVisibleRefresher", () => {
  function setup(visible: { value: boolean }) {
    vi.useFakeTimers({ now: 0 });
    const refresh = vi.fn();
    const refresher = createVisibleRefresher({
      intervalMs: 60_000,
      isVisible: () => visible.value,
      now: () => vi.getMockedSystemTime()?.getTime() ?? 0,
      refresh,
      setTimer: (callback, delay) => setTimeout(callback, delay),
      clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
    });
    return { refresh, refresher, [Symbol.dispose]: () => vi.useRealTimers() };
  }

  it("refreshes once a minute while visible", () => {
    using fixture = setup({ value: true });
    fixture.refresher.start();
    vi.advanceTimersByTime(59_999);
    expect(fixture.refresh).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    vi.advanceTimersByTime(60_000);
    expect(fixture.refresh).toHaveBeenCalledTimes(2);
  });

  it("stops while the page is hidden and catches up once when it is shown again", () => {
    const visible = { value: true };
    using fixture = setup(visible);
    fixture.refresher.start();
    visible.value = false;
    fixture.refresher.visibilityChanged();
    vi.advanceTimersByTime(10 * 60_000);
    expect(fixture.refresh).not.toHaveBeenCalled();
    visible.value = true;
    fixture.refresher.visibilityChanged();
    vi.advanceTimersByTime(0);
    expect(fixture.refresh).toHaveBeenCalledTimes(1);
  });

  it("stops for good when the view closes", () => {
    using fixture = setup({ value: true });
    fixture.refresher.start();
    vi.advanceTimersByTime(50_000);
    fixture.refresher.stop();
    vi.advanceTimersByTime(10 * 60_000);
    expect(fixture.refresh).not.toHaveBeenCalled();
  });
});
