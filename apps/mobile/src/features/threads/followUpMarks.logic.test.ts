import { MessageId, ThreadId, type MessageFollowUp } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import { activeFollowUps, nextFollowUpDueMs, snoozedUntil } from "./followUpMarks.logic";

const NOW = Date.parse("2026-12-15T12:00:00.000Z");

const mark = (id: string, overrides: Partial<MessageFollowUp> = {}): MessageFollowUp => ({
  id,
  threadId: ThreadId.make("chat"),
  threadTitle: "Chat",
  messageId: MessageId.make(`m-${id}`),
  excerpt: id,
  flaggedAt: "2026-12-15T10:00:00.000Z",
  doneAt: null,
  ...overrides,
});

const marks = [
  mark("open"),
  mark("legacy", { id: undefined }),
  mark("bookmark", { todo: false }),
  mark("done", { doneAt: "2026-12-15T11:00:00.000Z" }),
  mark("snoozed", { remindAt: "2026-12-15T13:00:00.000Z" }),
  mark("later", { remindAt: "2026-12-16T09:00:00.000Z" }),
  mark("due", { remindAt: "2026-12-15T11:30:00.000Z" }),
];

describe("activeFollowUps", () => {
  it("lists open to-dos in their order, hiding bookmarks, done ones and those snoozed until later", () => {
    expect(activeFollowUps(marks, NOW).map((item) => item.excerpt)).toEqual([
      "open",
      "legacy",
      "due",
    ]);
  });

  it("restores a snoozed to-do once it is due", () => {
    const due = Date.parse("2026-12-15T13:00:00.000Z");
    expect(activeFollowUps(marks, due).map((item) => item.excerpt)).toContain("snoozed");
  });

  it("lists nothing before the list loads", () => {
    expect(activeFollowUps(null, NOW)).toEqual([]);
  });
});

describe("nextFollowUpDueMs", () => {
  it("is the soonest snoozed open to-do's reminder, or null with none", () => {
    expect(nextFollowUpDueMs(marks, NOW)).toBe(Date.parse("2026-12-15T13:00:00.000Z"));
    expect(
      nextFollowUpDueMs([mark("open"), mark("due", { remindAt: "2026-12-15T11:30:00.000Z" })], NOW),
    ).toBeNull();
    expect(
      nextFollowUpDueMs(
        [
          mark("done", {
            doneAt: "2026-12-15T11:00:00.000Z",
            remindAt: "2026-12-16T00:00:00.000Z",
          }),
        ],
        NOW,
      ),
    ).toBeNull();
  });
});

describe("snoozedUntil", () => {
  it("names a future reminder on an open to-do only", () => {
    expect(snoozedUntil(marks[4]!, NOW)).toBe("2026-12-15T13:00:00.000Z");
    expect(snoozedUntil(marks[6]!, NOW)).toBeNull();
    expect(
      snoozedUntil(mark("b", { todo: false, remindAt: "2026-12-16T00:00:00.000Z" }), NOW),
    ).toBeNull();
  });
});
