import { CommentId, MessageId, ThreadId, type Comment, type CommentEntry } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  commentCheckStatus,
  commentExchanges,
  groupCommentMarkers,
  revisedCommentExchange,
  type CommentView,
} from "./comments.ts";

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

describe("revisedCommentExchange", () => {
  const check = { kind: "check", threadId: ThreadId.make("fork") } as const;
  const firstRevision = "2026-12-16T01:00:00.000Z";
  const secondRevision = "2026-12-16T02:00:00.000Z";
  const view = (revisedAt: string | null, entries: ReadonlyArray<CommentEntry>): CommentView => ({
    comment: { revisedAt } as Comment,
    number: 1,
    exchanges: commentExchanges(entries),
  });
  const entries = [
    entry(0, "question"),
    entry(1, "answer", { answers: 0 }),
    entry(2, "answer", { answers: 0, supersedes: 1, author: check, createdAt: firstRevision }),
    entry(3, "reply"),
    entry(4, "answer", { answers: 3 }),
    entry(5, "answer", { answers: 3, supersedes: 4, author: check, createdAt: secondRevision }),
    entry(6, "reply"),
    entry(7, "answer", { answers: 6, author: check, createdAt: "2026-12-16T03:00:00.000Z" }),
  ];

  it("finds the exchange the latest revision rewrote, not an earlier revision or a later reply", () => {
    const revised = revisedCommentExchange(view(secondRevision, entries));
    expect([revised?.asked.text, revised?.answer?.text, revised?.earlier?.text]).toEqual([
      "reply 3",
      "answer 5",
      "answer 4",
    ]);
    expect(revisedCommentExchange(view(firstRevision, entries))?.answer?.text).toBe("answer 2");
  });

  it("finds nothing when the revised answer has not arrived or nothing was revised", () => {
    expect(revisedCommentExchange(view(secondRevision, entries.slice(0, 5)))).toBeNull();
    expect(revisedCommentExchange(view(null, entries))).toBeNull();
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
