import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import {
  MIN_SCHEDULED_TASK_INTERVAL_MS,
  ScheduledTaskAgentUpsertSchedule,
  ScheduledTaskSchedule,
  ScheduledTaskUpsertSchedule,
  ScheduledTaskWebhookEndpoint,
} from "./scheduledTask.ts";

const decodeSchedule = Schema.decodeUnknownSync(ScheduledTaskSchedule);
const decodeUpsertSchedule = Schema.decodeUnknownSync(ScheduledTaskUpsertSchedule);
const decodeAgentSchedule = Schema.decodeUnknownSync(ScheduledTaskAgentUpsertSchedule);
const decodeWebhookEndpoint = Schema.decodeUnknownSync(ScheduledTaskWebhookEndpoint);
const encodeWebhookEndpoint = Schema.encodeSync(ScheduledTaskWebhookEndpoint);

describe("ScheduledTaskWebhookEndpoint", () => {
  it("sends the retired url as null and ignores one it receives", () => {
    const endpoint = decodeWebhookEndpoint({
      path: "deploys",
      url: "https://hooks.test/deploys",
      hasSecret: true,
    });
    expect(endpoint).toEqual({ path: "deploys", hasSecret: true });
    expect(encodeWebhookEndpoint(endpoint)).toEqual({
      path: "deploys",
      url: null,
      hasSecret: true,
    });
  });
});

describe("ScheduledTaskSchedule", () => {
  it("keeps legacy sub-minute persisted schedules readable", () => {
    expect(
      decodeSchedule({
        type: "interval",
        everyMs: MIN_SCHEDULED_TASK_INTERVAL_MS - 1,
      }),
    ).toEqual({
      type: "interval",
      everyMs: MIN_SCHEDULED_TASK_INTERVAL_MS - 1,
    });
  });

  it("accepts minute-resolution cron schedules and rejects invalid or second-resolution ones", () => {
    const cron = { type: "cron", expression: "*/5 * * * *" };
    expect(decodeSchedule(cron)).toEqual(cron);
    expect(decodeUpsertSchedule(cron)).toEqual(cron);
    expect(decodeAgentSchedule(cron)).toEqual(cron);
    for (const expression of ["60 * * * *", "* * * * * *", "@reboot"]) {
      expect(() => decodeUpsertSchedule({ type: "cron", expression })).toThrow();
    }
  });

  it("accepts a one-time run only with an offset", () => {
    for (const runAt of ["2026-11-03T09:00Z", "2026-11-03T09:00:00.000-08:00"]) {
      expect(decodeUpsertSchedule({ type: "once", runAt })).toEqual({ type: "once", runAt });
    }
    for (const runAt of [
      "2026-11-03T09:00",
      "2026-13-03T09:00Z",
      "2026-02-30T09:00Z",
      "9999-12-31T23:30-01:00",
      "0000-01-01T00:00+00:01",
      "tomorrow",
    ]) {
      expect(() => decodeUpsertSchedule({ type: "once", runAt })).toThrow();
    }
  });
});

it.each(["literal", " ", "\t\n", "{{body.bad", "{{unknown.field}}"])(
  "rejects invalid dedupe template %s",
  (replayKey) => {
    expect(() => decodeUpsertSchedule({ type: "webhook", dedupe: { replayKey } })).toThrow();
    expect(() =>
      decodeUpsertSchedule({ type: "webhook", dedupe: { coalesceKey: replayKey } }),
    ).toThrow();
  },
);
describe("webhook filters", () => {
  const accepts = (filters: unknown) => {
    try {
      decodeUpsertSchedule({ type: "webhook", filters });
      return true;
    } catch {
      return false;
    }
  };

  it("rejects empty or unknown paths, unknown ops, and values that do not fit the op", () => {
    expect(accepts([{ path: "", op: "exists" }])).toBe(false);
    expect(accepts([{ path: "  ", op: "exists" }])).toBe(false);
    expect(accepts([{ path: "request", op: "exists" }])).toBe(false);
    expect(accepts([{ path: "header.x-github-event", op: "exists" }])).toBe(false);
    expect(accepts([{ path: "body.action", op: "in", value: "opened" }])).toBe(false);
    expect(accepts([{ path: "body.action", op: "in", value: [] }])).toBe(false);
    for (const value of ["", " opened", "opened ", "a,b"]) {
      expect(accepts([{ path: "body.action", op: "in", value: [value] }])).toBe(false);
    }
    expect(accepts([{ path: "body.label.name", op: "in", value: ["needs review"] }])).toBe(true);
    expect(accepts([{ path: "body.action", op: "equals" }])).toBe(false);
    expect(accepts([{ path: "body.action", op: "matches", value: "^opened$" }])).toBe(false);
  });
});

describe("ScheduledTaskAgentUpsertSchedule", () => {
  // Agents' scheduling tool must keep its schema; the counted turn trigger is for people only.
  it("offers agents no every-N-turns count, unlike the full upsert schedule", () => {
    const jsonSchema = (schema: Schema.Top) => JSON.stringify(Schema.toJsonSchemaDocument(schema));
    expect(jsonSchema(ScheduledTaskAgentUpsertSchedule)).not.toContain("everyTurns");
    expect(jsonSchema(ScheduledTaskUpsertSchedule)).toContain("everyTurns");
    const counted = { type: "event", event: "run_ended", everyTurns: 3 };
    expect(decodeAgentSchedule(counted)).not.toHaveProperty("everyTurns");
    expect(decodeUpsertSchedule(counted)).toMatchObject({ everyTurns: 3 });
  });

  it("offers agents no context threshold, unlike the full upsert schedule", () => {
    const jsonSchema = (schema: Schema.Top) => JSON.stringify(Schema.toJsonSchemaDocument(schema));
    expect(jsonSchema(ScheduledTaskAgentUpsertSchedule)).not.toContain("contextPercent");
    const threshold = { type: "event", event: "run_ended", contextPercent: 80 };
    expect(decodeAgentSchedule(threshold)).not.toHaveProperty("contextPercent");
    expect(decodeUpsertSchedule(threshold)).toMatchObject({ contextPercent: 80 });
    expect(() => decodeUpsertSchedule({ ...threshold, contextPercent: 100 })).toThrow();
  });

  it("offers agents no tool-use condition, unlike the full upsert schedule", () => {
    const jsonSchema = (schema: Schema.Top) => JSON.stringify(Schema.toJsonSchemaDocument(schema));
    expect(jsonSchema(ScheduledTaskAgentUpsertSchedule)).not.toContain("unlessToolUsed");
    const reminder = { type: "event", event: "run_ended", unlessToolUsed: " question_ask " };
    expect(decodeAgentSchedule(reminder)).not.toHaveProperty("unlessToolUsed");
    expect(decodeUpsertSchedule(reminder)).toMatchObject({ unlessToolUsed: "question_ask" });
  });

  it("offers agents no channel post trigger, unlike the full upsert schedule", () => {
    const channelId = "8c1b8a4e-1c2d-4e5f-8a9b-0c1d2e3f4a5b";
    const trigger = { type: "event", event: "channel_post", channelId };
    expect(() => decodeAgentSchedule(trigger)).toThrow();
    expect(decodeUpsertSchedule(trigger)).toMatchObject({ channelId });
  });
});
