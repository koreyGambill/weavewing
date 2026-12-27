import { ScheduledTaskId, ThreadId } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  resolveThreadScheduledMessages,
  resolveThreadWakes,
  summarizeThreadWakes,
  wakeWaitsOnDetail,
} from "./threadWakes.ts";

describe("resolveThreadWakes", () => {
  const NOW = Date.parse("2026-12-09T12:00:00.000Z");
  const threadId = ThreadId.make("thread-a");
  const inTwoHours = "2026-12-09T14:00:00.000Z";
  const deploy = {
    id: ScheduledTaskId.make("deploy"),
    title: "Check the deploy",
    threadId,
    enabled: true,
    wake: true,
    schedule: { type: "once" as const, runAt: inTwoHours },
    nextRunAt: inTwoHours,
  };
  const review = {
    id: ScheduledTaskId.make("review"),
    title: "Merge after review",
    threadId,
    enabled: true,
    wake: true,
    schedule: {
      type: "interval" as const,
      everyMs: 60_000,
      wakeWhen: { type: "task_finished" as const, task: "Review: auth" },
    },
  };
  const elsewhere = { ...deploy, id: ScheduledTaskId.make("other"), threadId: ThreadId.make("b") };
  const rule = { ...deploy, id: ScheduledTaskId.make("rule"), title: "Reminder", wake: undefined };

  it("lists this thread's wakes, timed ones first, and no automations", () => {
    const wakes = resolveThreadWakes(threadId, [review, elsewhere, rule, deploy]);
    expect(wakes.map((wake) => wake.id)).toEqual([deploy.id, review.id]);
    expect(summarizeThreadWakes(wakes, NOW)).toEqual({
      count: 2,
      next: "in 2h",
      description:
        "2 wakes: Check the deploy (In 2h), Merge after review (When task Review: auth finishes)",
    });
    expect(wakes.map((wake) => wakeWaitsOnDetail(wake, NOW))).toEqual([
      "in 2h",
      "when task Review: auth finishes",
    ]);
    expect(resolveThreadWakes(threadId, null)).toEqual([]);
    expect(summarizeThreadWakes([], NOW)).toBeNull();
  });

  it("names the thread a wake waits on by its title, and by its id when it is unknown", () => {
    const watched = ThreadId.make("mcp-launch-0123");
    const followUp = {
      ...review,
      id: ScheduledTaskId.make("follow-up"),
      schedule: {
        type: "interval" as const,
        everyMs: 60_000,
        wakeWhen: { type: "thread_finished" as const, threadId: watched },
      },
    };
    const titles = new Map([[watched, "Follow up after the payments review"]]);
    const [named] = resolveThreadWakes(threadId, [followUp], (id) => titles.get(id) ?? null);
    expect(named && wakeWaitsOnDetail(named, NOW)).toBe(
      "when thread “Follow up after the payments review” finishes",
    );
    const [unknown] = resolveThreadWakes(threadId, [followUp], () => null);
    expect(unknown?.event).toBe("When thread mcp-launch-0123 finishes");
  });

  it("lists a wake that failed, last and with its error, and drops one that is done", () => {
    const failed = {
      ...deploy,
      id: ScheduledTaskId.make("failed"),
      nextRunAt: null,
      wakeError: "Provider unavailable",
    };
    const done = { ...deploy, id: ScheduledTaskId.make("done"), nextRunAt: null };
    const wakes = resolveThreadWakes(threadId, [failed, done, deploy]);
    expect(wakes.map((wake) => [wake.id, wake.failed])).toEqual([
      [deploy.id, null],
      [failed.id, "Provider unavailable"],
    ]);
    expect(summarizeThreadWakes(wakes, NOW)?.description).toBe(
      "2 wakes: Check the deploy (In 2h), Check the deploy (Failed)",
    );
  });
});

describe("resolveThreadScheduledMessages", () => {
  const threadId = ThreadId.make("thread-a");
  const message = (id: string, runAt: string, extra: object = {}) => ({
    id: ScheduledTaskId.make(id),
    title: "Scheduled message",
    threadId,
    enabled: true,
    wake: true,
    schedule: { type: "once" as const, runAt },
    nextRunAt: runAt,
    message: { preview: id, attachmentCount: 0 },
    ...extra,
  });

  it("names a picture in the preview, also when its address was cut off", () => {
    const task = message("door", "2026-12-10T09:00:00.000Z", {
      message: { preview: "Paint ![door.png](weave-context://v1/im…", attachmentCount: 1 },
    });
    expect(resolveThreadScheduledMessages(threadId, [task])[0]?.preview).toBe("Paint door.png…");
  });

  it("lists this thread's messages soonest first, failed ones last, and leaves out wakes", () => {
    const later = message("later", "2026-12-10T09:00:00.000Z");
    const soon = message("soon", "2026-12-09T12:30:00.000Z");
    const failed = message("failed", "2026-12-09T11:00:00.000Z", {
      nextRunAt: null,
      wakeError: "The thread is archived.",
    });
    const sent = message("sent", "2026-12-09T11:30:00.000Z", { nextRunAt: null });
    const wake = { ...soon, id: ScheduledTaskId.make("wake"), message: undefined };
    const elsewhere = { ...soon, id: ScheduledTaskId.make("b"), threadId: ThreadId.make("b") };
    expect(
      resolveThreadScheduledMessages(threadId, [failed, later, wake, sent, elsewhere, soon]).map(
        (entry) => [entry.id, entry.failed],
      ),
    ).toEqual([
      ["soon", null],
      ["later", null],
      ["failed", "The thread is archived."],
    ]);
  });
});
