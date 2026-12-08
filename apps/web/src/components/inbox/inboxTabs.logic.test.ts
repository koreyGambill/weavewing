import type { Notification, NotificationId, ScheduledTaskId, ThreadId } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import { selectInboxTab } from "./inboxTabs.logic";

const NOW = Date.parse("2026-01-02T00:00:00.000Z");

const notification = (id: string, overrides: Partial<Notification> = {}): Notification => ({
  id: id as NotificationId,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  severity: "info",
  title: id,
  source: { kind: "automation", scheduledTaskId: "task-ci" as ScheduledTaskId, runId: "run-1" },
  threadId: null,
  projectId: null,
  readAt: null,
  dismissedAt: null,
  snoozedUntil: null,
  repeatCount: 0,
  ...overrides,
});

const items = (...notifications: Notification[]) =>
  notifications.map((entry) => ({ notification: entry }));
const titles = (shown: ReadonlyArray<{ notification: Notification }>) =>
  shown.map(({ notification: entry }) => entry.title);

describe("selectInboxTab", () => {
  const all = items(
    notification("thread note", { threadId: "thread-1" as ThreadId }),
    notification("automation failure", { severity: "warning" }),
    notification("dismissed", { dismissedAt: "2026-01-01T01:00:00.000Z" }),
    notification("snoozed", { severity: "critical", snoozedUntil: "2026-01-03T00:00:00.000Z" }),
  );

  it("lists thread notifications and alerts together in the Inbox tab", () => {
    const result = selectInboxTab(all, "inbox", NOW);
    expect(titles(result.shown)).toEqual(["thread note", "automation failure"]);
    expect(result).toMatchObject({ snoozedCount: 1, urgent: false });
  });

  it("lists no notifications under Waiting, which shows threads instead", () => {
    expect(selectInboxTab(all, "waiting", NOW).shown).toEqual([]);
  });

  it("is urgent only while a critical notification is unread in the Inbox", () => {
    expect(
      selectInboxTab(items(notification("disk full", { severity: "critical" })), "inbox", NOW)
        .urgent,
    ).toBe(true);
    const read = items(
      notification("disk full", { severity: "critical", readAt: "2026-01-01T01:00:00.000Z" }),
    );
    expect(selectInboxTab(read, "inbox", NOW).urgent).toBe(false);
  });
});
