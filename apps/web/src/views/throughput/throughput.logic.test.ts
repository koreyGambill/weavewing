import type { ThroughputSummary } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  createVisibleRefresher,
  gatesWindowLabel,
  landingsNote,
  throughputHeadline,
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
        outsideShare: 0.71,
      },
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
  it("says when the machine is over its cores and how much ran outside the scheduler", () => {
    expect(throughputHeadline(summary())).toBe(
      "This machine is over its cores: load 18.4 on 16, 71% of busy CPU outside the scheduler.",
    );
  });

  it("leaves out the share it could not measure rather than showing zero", () => {
    expect(throughputHeadline(summary({ scheduler: missing("Sparkwing is not installed.") }))).toBe(
      "This machine is over its cores: load 18.4 on 16.",
    );
    expect(throughputHeadline(summary({ machine: missing("Windows reports no load.") }))).toBe(
      "Machine load is not measured: Windows reports no load.",
    );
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
    expect(landingsNote({ ...landings, byPush: 14, byFetch: 1 })).toBe(
      "Updates of main seen by this checkout: 14 at push time, 1 by fetch. A fetch can hold several landings, so the count can be low.",
    );
  });

  it("says so when every landing was pushed from somewhere else", () => {
    expect(landingsNote({ ...landings, byPush: 0, byFetch: 3 })).toContain(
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
