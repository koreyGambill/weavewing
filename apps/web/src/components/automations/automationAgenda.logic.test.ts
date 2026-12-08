import type { ScheduledTask } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import { automationAgenda } from "./automationAgenda.logic";

const task = (id: string, fields: Partial<Record<keyof ScheduledTask, unknown>> = {}) =>
  ({
    id,
    title: id,
    enabled: true,
    nextRunAt: "2026-12-08T00:00:00.000Z",
    schedule: { type: "event", event: "run_ended" },
    ...fields,
  }) as unknown as ScheduledTask;

const at = (iso: string) => Date.parse(iso);
// A UTC day; fixed-time schedules below follow other zones to prove the conversion.
const day = { dayStart: at("2026-12-08T00:00:00Z"), dayEnd: at("2026-12-09T00:00:00Z") };
const times = (entries: ReturnType<typeof automationAgenda>) =>
  entries.map((entry) =>
    entry.kind === "at"
      ? `${entry.task.id}@${new Date(entry.at).toISOString().slice(11, 16)}`
      : `${entry.task.id}~${entry.everyMs}`,
  );

describe("automationAgenda", () => {
  it("places fixed-time runs at the server zone's wall clock and honors weekdays", () => {
    const tasks = [
      // 09:30 in New York is 14:30 UTC in December.
      task("daily", { schedule: { type: "fixed_time", timeOfDay: "09:30" } }),
      // 2026-12-08 is a Tuesday (2) in New York.
      task("weekend", { schedule: { type: "fixed_time", timeOfDay: "09:30", weekdays: [0, 6] } }),
    ];
    expect(
      times(automationAgenda({ tasks, ...day, now: day.dayStart, timeZone: "America/New_York" })),
    ).toEqual(["daily@14:30"]);
  });

  it("finds both server dates a local day spans", () => {
    // In Tokyo (UTC+9) the UTC day covers 09:00 on the 8th to 09:00 on the 9th.
    const tasks = [task("early", { schedule: { type: "fixed_time", timeOfDay: "08:00" } })];
    expect(
      times(automationAgenda({ tasks, ...day, now: day.dayStart, timeZone: "Asia/Tokyo" })),
    ).toEqual(["early@23:00"]);
  });

  it("steps hourly intervals from the next run and folds shorter ones into one row", () => {
    const tasks = [
      task("six-hourly", {
        nextRunAt: "2026-12-07T22:00:00.000Z",
        schedule: { type: "interval", everyMs: 6 * 3_600_000 },
      }),
      task("often", { schedule: { type: "interval", everyMs: 5 * 60_000 } }),
    ];
    expect(times(automationAgenda({ tasks, ...day, now: day.dayStart }))).toEqual([
      "often~300000",
      "six-hourly@04:00",
      "six-hourly@10:00",
      "six-hourly@16:00",
      "six-hourly@22:00",
    ]);
  });

  it("leaves out past runs, paused tasks, finished ones and untimed triggers", () => {
    const tasks = [
      task("once", {
        nextRunAt: "2026-12-08T15:00:00.000Z",
        schedule: { type: "once", runAt: "2026-12-08T15:00:00Z" },
      }),
      task("earlier", {
        nextRunAt: "2026-12-08T08:00:00.000Z",
        schedule: { type: "once", runAt: "2026-12-08T08:00:00Z" },
      }),
      task("paused", { enabled: false, schedule: { type: "fixed_time", timeOfDay: "18:00" } }),
      task("done", { nextRunAt: null, schedule: { type: "fixed_time", timeOfDay: "18:00" } }),
      task("event"),
      task("webhook", { schedule: { type: "webhook" } }),
      task("idle", { schedule: { type: "interval", everyMs: 1_800_000, idleCheckin: true } }),
    ];
    expect(
      times(automationAgenda({ tasks, ...day, now: at("2026-12-08T12:00:00Z"), timeZone: "UTC" })),
    ).toEqual(["once@15:00"]);
    expect(automationAgenda({ tasks, ...day, now: day.dayEnd })).toEqual([]);
  });
});
