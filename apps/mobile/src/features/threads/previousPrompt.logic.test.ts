import { MessageId, ScheduledTaskId, ThreadId } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { ThreadFeedEntry, ThreadFeedMessage } from "../../lib/threadActivity";
import {
  humanPrompts,
  isHumanPrompt,
  promptAboveVisibleTop,
  promptBefore,
  promptSnippet,
} from "./previousPrompt.logic";

function message(
  id: string,
  role: "user" | "assistant",
  text: string,
  extra: Partial<ThreadFeedMessage> = {},
): ThreadFeedEntry {
  return {
    type: "message",
    id,
    createdAt: "2026-12-01T00:00:00.000Z",
    message: {
      id: MessageId.make(id),
      role,
      text,
      attachments: [],
      runId: null,
      streaming: false,
      ...extra,
    } as ThreadFeedMessage,
  };
}

describe("isHumanPrompt", () => {
  it("counts the person's prompts and steers", () => {
    expect(isHumanPrompt(message("u1", "user", "Fix the bug"))).toBe(true);
    expect(isHumanPrompt(message("u2", "user", "also check tests", { inputIntent: "steer" }))).toBe(
      true,
    );
  });

  it("skips assistant replies, automations, agents, Weave and compaction", () => {
    expect(isHumanPrompt(message("a1", "assistant", "Done"))).toBe(false);
    expect(
      isHumanPrompt(
        message("s1", "user", "nightly", { scheduledTaskId: ScheduledTaskId.make("task-1") }),
      ),
    ).toBe(false);
    expect(
      isHumanPrompt(
        message("g1", "user", "from a delegate", {
          createdBy: "agent",
          senderThreadId: ThreadId.make("thread-2"),
        }),
      ),
    ).toBe(false);
    expect(
      isHumanPrompt(
        message("w1", "user", "resume", { createdBy: "agent", creationSource: "server" }),
      ),
    ).toBe(false);
    expect(isHumanPrompt(message("c1", "user", "/compact"))).toBe(false);
  });
});

describe("prompt search", () => {
  const feed = [
    message("u1", "user", "first"),
    message("a1", "assistant", "reply one"),
    message("s1", "user", "nightly", { scheduledTaskId: ScheduledTaskId.make("task-1") }),
    message("u2", "user", "second"),
    message("a2", "assistant", "reply two"),
    message("u3", "user", "third"),
  ];

  it("finds the nearest prompt before an entry or the end", () => {
    expect(promptBefore(feed, null)?.id).toBe("u3");
    expect(promptBefore(feed, "u3")?.id).toBe("u2");
    expect(promptBefore(feed, "u2")?.id).toBe("u1");
    expect(promptBefore(feed, "u1")).toBeNull();
  });

  it("has no earlier prompt for an entry the feed no longer holds", () => {
    expect(promptBefore(feed, "gone-after-reconnect")).toBeNull();
  });

  it("picks the nearest prompt that starts above the visible top", () => {
    const prompts = humanPrompts(feed);
    const positions = new Map([
      ["u1", 0],
      ["u2", 400],
      ["u3", 900],
    ]);
    const positionOf = (id: string) => positions.get(id);
    // u3 cut off at the top counts; u3 starting right at or below the top does not.
    expect(promptAboveVisibleTop(prompts, positionOf, 950)?.id).toBe("u3");
    expect(promptAboveVisibleTop(prompts, positionOf, 900.5)?.id).toBe("u2");
    expect(promptAboveVisibleTop(prompts, positionOf, 880)?.id).toBe("u2");
    expect(promptAboveVisibleTop(prompts, positionOf, 0)).toBeNull();
  });

  it("skips prompts the list does not show", () => {
    const prompts = humanPrompts(feed);
    expect(promptAboveVisibleTop(prompts, (id) => (id === "u1" ? 0 : undefined), 2_000)?.id).toBe(
      "u1",
    );
  });

  it("shortens a prompt to one tidy line", () => {
    expect(promptSnippet("  fix\n\nthe   bug ")).toBe("fix the bug");
    expect(promptSnippet("")).toBe("Attachment");
    expect(promptSnippet("Paint ![door.png](weave-context://v1/image/image_door)")).toBe(
      "Paint door.png",
    );
    expect(promptSnippet("x".repeat(200), 10)).toBe(`${"x".repeat(9)}…`);
  });
});
