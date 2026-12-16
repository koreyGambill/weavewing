import { CommentId, MessageId, ThreadId, type Comment, type CommentEntry } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import { commentCheckStatus, commentExchanges, groupCommentMarkers } from "./comments.ts";

const at = "2026-12-16T00:00:00.000Z";
const entry = (
  ordinal: number,
  kind: CommentEntry["kind"],
  extra: Partial<CommentEntry> = {},
): CommentEntry => ({
  commentId: CommentId.make("C1"),
  threadId: ThreadId.make("thread"),
  ordinal,
  kind,
  author: kind === "answer" ? { kind: "quick", model: "m" } : { kind: "user" },
  depth: "short",
  status: "complete",
  text: `${kind} ${ordinal}`,
  createdAt: at,
  updatedAt: at,
  ...extra,
});

describe("commentExchanges", () => {
  it("shows the revised answer and folds the one it replaced", () => {
    const exchanges = commentExchanges([
      entry(0, "question"),
      entry(1, "answer", { answers: 0 }),
      entry(2, "reply"),
      entry(3, "answer", { answers: 2 }),
      entry(4, "answer", {
        answers: 0,
        supersedes: 1,
        author: { kind: "check", threadId: ThreadId.make("fork") },
      }),
      entry(5, "note", { answers: 0, author: { kind: "check", threadId: ThreadId.make("fork") } }),
    ]);
    expect(
      exchanges.map(({ asked, answer, earlier }) => [
        asked.text,
        answer?.text ?? null,
        earlier?.text ?? null,
      ]),
    ).toEqual([
      ["question 0", "answer 4", "answer 1"],
      ["reply 2", "answer 3", null],
    ]);
  });
});

describe("groupCommentMarkers", () => {
  it("shares one marker between comments that start on the same line", () => {
    expect(
      groupCommentMarkers([{ top: 40 }, { top: 0 }, { top: 3 }]).map((group) => [
        group.top,
        group.items.length,
      ]),
    ).toEqual([
      [0, 2],
      [40, 1],
    ]);
  });
});

describe("commentCheckStatus", () => {
  it("offers to open a running check that waits for an approval", () => {
    const comment = {
      state: "open",
      check: {
        state: "running",
        forkThreadId: ThreadId.make("fork"),
        messageId: MessageId.make("turn"),
        waiting: true,
        updatedAt: at,
      },
    } as unknown as Comment;
    expect(commentCheckStatus(comment)).toMatchObject({ tone: "attention", action: "open" });
  });
});
