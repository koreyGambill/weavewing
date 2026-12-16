import { CommentId, MessageId, ThreadId, type Comment, type CommentEntry } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import { assembleCommentLedger } from "./commentPrompts.ts";

const threadId = ThreadId.make("thread-1");
const at = "2026-12-16T00:00:00.000Z";

function comment(n: number, overrides: Partial<Comment> = {}): Comment {
  return {
    id: CommentId.make(`C${n}`),
    threadId,
    anchor: {
      kind: "message",
      messageId: MessageId.make("message-1"),
      text: `quoted passage ${n}`,
      start: n,
      end: n + 10,
      prefix: "",
      suffix: "",
    },
    state: "open",
    check: { state: "confirmed", forkThreadId: null, updatedAt: at },
    note: null,
    revisedAt: null,
    createdAt: at,
    updatedAt: at,
    ...overrides,
  };
}

function entries(n: number, size: number): ReadonlyArray<CommentEntry> {
  const base = {
    commentId: CommentId.make(`C${n}`),
    threadId,
    depth: "short" as const,
    status: "complete" as const,
    createdAt: at,
    updatedAt: at,
  };
  return [
    {
      ...base,
      ordinal: 0,
      kind: "question",
      author: { kind: "user" },
      text: `question ${n} ${"q".repeat(size)}`,
    },
    {
      ...base,
      ordinal: 1,
      kind: "answer",
      author: { kind: "quick", model: "claude-haiku-5-5" },
      answers: 0,
      text: `answer ${n} ${"a".repeat(size)}`,
    },
  ];
}

function ledgerFor(count: number, size: number, budgetChars?: number) {
  const comments = Array.from({ length: count }, (_, index) => comment(index + 1));
  return assembleCommentLedger({
    comments,
    entries: comments.flatMap((_, index) => entries(index + 1, size)),
    newest: CommentId.make(`C${count}`),
    ...(budgetChars === undefined ? {} : { budgetChars }),
  });
}

describe("assembleCommentLedger", () => {
  it.each([
    { label: "under budget", count: 8, size: 50, budgetChars: undefined },
    { label: "far over budget", count: 500, size: 4_000, budgetChars: 24_000 },
  ])("names every earlier comment by id $label", ({ count, size, budgetChars }) => {
    const ledger = ledgerFor(count, size, budgetChars);
    for (let n = 1; n < count; n++) expect(ledger).toContain(`(C${n}, `);
  });

  it("keeps the newest comment's question and answer whole while clipping older ones", () => {
    const ledger = ledgerFor(40, 4_000, 24_000);
    expect(ledger).toContain(`question 40 ${"q".repeat(4_000)}`);
    expect(ledger).toContain(`answer 40 ${"a".repeat(4_000)}`);
    expect(ledger).toContain("comment_read C1 has the full text");
    expect(ledger).not.toContain(`answer 1 ${"a".repeat(4_000)}`);
  });

  it("lists comments whose checks have not finished as pending", () => {
    const comments = [
      comment(1),
      comment(2, { check: { state: "running", forkThreadId: null, updatedAt: at } }),
      comment(3, { check: { state: "queued", forkThreadId: null, updatedAt: at } }),
    ];
    const ledger = assembleCommentLedger({
      comments,
      entries: [1, 2, 3].flatMap((n) => entries(n, 10)),
      newest: CommentId.make("C3"),
    });
    expect(ledger).toMatch(/<pending>[^<]*#2 \(C2\)[^<]*<\/pending>/);
    expect(ledger).not.toMatch(/<pending>[^<]*C3/);
  });
});
