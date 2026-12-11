import { EnvironmentId, type ScheduledTask } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  automationList,
  lastRunLabel,
  nextFiring,
  nextFiringLabel,
  pendingWakes,
} from "./automationsTool.logic";

const NOW = Date.parse("2026-12-09T12:00:00.000Z");
const local = EnvironmentId.make("local");
const remote = EnvironmentId.make("remote");

const task = (id: string, fields: Partial<Record<keyof ScheduledTask, unknown>> = {}) =>
  ({
    id,
    title: `Task ${id}`,
    prompt: "Check things",
    enabled: true,
    projectId: "project:a",
    threadId: null,
    createdBy: "user",
    schedule: { type: "interval", everyMs: 3_600_000 },
    nextRunAt: null,
    lastRunAt: null,
    lastRunStatus: "never",
    ...fields,
  }) as unknown as ScheduledTask;

const at = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();
const ids = (rows: ReadonlyArray<{ task: ScheduledTask }>) => rows.map((row) => row.task.id);
const options = { thread: null, filter: "", status: "all", nowMs: NOW } as const;

describe("automationList", () => {
  it("orders every environment's rules by next firing, events after timed ones, paused last", () => {
    const list = automationList(
      [
        { environmentId: local, task: task("paused", { enabled: false, nextRunAt: at(1) }) },
        { environmentId: local, task: task("webhook", { schedule: { type: "webhook" } }) },
        { environmentId: remote, task: task("later", { nextRunAt: at(120) }) },
        {
          environmentId: local,
          task: task("event", { schedule: { type: "event", event: "thread_created" } }),
        },
        { environmentId: local, task: task("soon", { nextRunAt: at(5) }) },
        {
          environmentId: local,
          task: task("turns-far", {
            schedule: { type: "event", event: "run_ended", everyTurns: 10 },
            turnCount: 2,
          }),
        },
        {
          environmentId: remote,
          task: task("turns-near", {
            schedule: { type: "event", event: "run_ended", everyTurns: 3 },
            turnCount: 2,
          }),
        },
      ],
      options,
    );
    expect(ids(list.rules)).toEqual([
      "soon",
      "later",
      "turns-near",
      "turns-far",
      "event",
      "webhook",
      "paused",
    ]);
    expect(list.rules.map((row) => row.environmentId)).toEqual([
      local,
      remote,
      remote,
      local,
      local,
      local,
      local,
    ]);
  });

  it("leaves agents' wakes out and keeps their recurring rules", () => {
    const wake = task("wake", {
      createdBy: "agent",
      wake: true,
      nextRunAt: at(1),
      schedule: { type: "once", runAt: at(1) },
    });
    const reminder = task("reminder", {
      schedule: { type: "once", runAt: at(20) },
      nextRunAt: at(20),
    });
    const checkin = task("checkin", {
      createdBy: "agent",
      nextRunAt: at(30),
      schedule: { type: "interval", everyMs: 1_800_000, idleCheckin: true },
    });
    const list = automationList(
      [wake, reminder, checkin].map((entry) => ({ environmentId: local, task: entry })),
      options,
    );
    expect(ids(list.rules)).toEqual(["reminder", "checkin"]);
    expect(list.finished).toEqual([]);
  });

  it("scopes to the open thread's environment and the rules that reach that thread", () => {
    const thread = {
      environmentId: local,
      context: { threadId: "thread:1", projectId: "project:a", lineage: ["thread:1"] },
    };
    const list = automationList(
      [
        { environmentId: local, task: task("bound", { threadId: "thread:1" }) },
        { environmentId: local, task: task("unbound") },
        { environmentId: remote, task: task("remote", { threadId: "thread:1" }) },
        {
          environmentId: local,
          task: task("off", {
            schedule: { type: "event", event: "run_ended" },
            disabledThreadIds: ["thread:1"],
          }),
        },
      ],
      { ...options, thread },
    );
    expect(ids(list.rules)).toEqual(["bound"]);
    expect(ids(list.off)).toEqual(["off"]);
  });
});

describe("labels", () => {
  it("says when a rule fires next in words", () => {
    const label = (fields: Partial<Record<keyof ScheduledTask, unknown>>) =>
      nextFiringLabel(nextFiring(task("t", fields)), NOW);
    expect(label({ nextRunAt: at(13 * 60) })).toBe("In 13h");
    expect(label({ nextRunAt: at(0) })).toBe("Now");
    expect(label({ schedule: { type: "event", event: "run_ended" } })).toBe("On event");
    expect(label({ schedule: { type: "webhook" } })).toBe("On request");
    const turns = { type: "event", event: "run_ended", everyTurns: 3 };
    expect(label({ schedule: turns })).toBe("In 3 turns");
    expect(label({ schedule: turns, turnCount: 2 })).toBe("Next turn");
    expect(label({ schedule: turns, turnCount: 2, enabled: false })).toBe("Not scheduled");
    expect(label({ enabled: false, nextRunAt: at(5) })).toBe("Not scheduled");
  });

  it("says how the last run went", () => {
    expect(lastRunLabel(task("t"), NOW)).toEqual({ text: "Never", tone: "plain" });
    expect(
      lastRunLabel(task("t", { lastRunAt: at(-40), lastRunStatus: "succeeded" }), NOW),
    ).toEqual({ text: "40m ago", tone: "plain" });
    expect(lastRunLabel(task("t", { lastRunAt: at(-420), lastRunStatus: "failed" }), NOW)).toEqual({
      text: "Failed 7h ago",
      tone: "failed",
    });
    expect(lastRunLabel(task("t", { lastRunStatus: "running" }), NOW).tone).toBe("running");
  });
});

describe("pendingWakes", () => {
  it("counts agents' wakes that can still fire, not scheduled messages, and names each thread once", () => {
    const wake = (id: string, threadId: string, nextRunAt: string | null) =>
      task(id, { wake: true, createdBy: "agent", threadId, nextRunAt });
    const entries = [
      { environmentId: local, task: wake("a", "thread:1", "2026-12-09T13:00:00.000Z") },
      { environmentId: local, task: wake("b", "thread:1", "2026-12-09T14:00:00.000Z") },
      { environmentId: remote, task: wake("c", "thread:1", "2026-12-09T14:00:00.000Z") },
      { environmentId: local, task: wake("failed", "thread:2", null) },
      { environmentId: local, task: task("rule", { nextRunAt: "2026-12-09T13:00:00.000Z" }) },
      {
        environmentId: local,
        task: task("message", {
          wake: true,
          threadId: "thread:3",
          nextRunAt: "2026-12-09T13:00:00.000Z",
          message: { text: "Check the deploy", attachments: [] },
        }),
      },
    ];
    expect(pendingWakes(entries)).toEqual({
      count: 3,
      threads: [
        { environmentId: local, threadId: "thread:1" },
        { environmentId: remote, threadId: "thread:1" },
      ],
    });
  });
});
