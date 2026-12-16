import {
  CommandId,
  CommentId,
  MessageId,
  ThreadId,
  type Comment,
  type CommentEntry,
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type ThreadComments,
} from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  type CommentCommand,
  type CommentDecision,
  decideCommentCommand,
  isCommentDecisionError,
} from "./commentDecisions.ts";

const threadId = ThreadId.make("thread-owner");
const forkThreadId = ThreadId.make("thread-fork");
const messageId = MessageId.make("message-1");
const now = "2026-12-16T00:00:00.000Z";
const commandId = CommandId.make("command-1");

const thread = {
  id: threadId,
  deletedAt: null,
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
} as unknown as OrchestrationV2AppThread;

const message = (streaming = false) =>
  ({ id: messageId, streaming }) as unknown as OrchestrationV2ConversationMessage;

const anchor = {
  kind: "message" as const,
  messageId,
  text: "the passage",
  start: 0,
  end: 11,
  prefix: "",
  suffix: "",
};

function decide(
  command: CommentCommand,
  state: ThreadComments = { comments: [], entries: [] },
  options: { readonly streaming?: boolean } = {},
) {
  return decideCommentCommand({
    command,
    thread,
    state,
    message: message(options.streaming),
    now,
  });
}

function accepted(result: ReturnType<typeof decide>): CommentDecision {
  if (isCommentDecisionError(result)) throw new Error(`rejected: ${result.reason}`);
  return result;
}

function created(): ThreadComments {
  const decision = accepted(
    decide({ type: "comment.create", commandId, threadId, anchor, text: "Why?" }),
  );
  return { comments: decision.comments, entries: decision.entries };
}

const running = (state: ThreadComments): ThreadComments => ({
  ...state,
  comments: state.comments.map((comment): Comment => ({
    ...comment,
    check: { state: "running", forkThreadId, updatedAt: now },
  })),
});

describe("decideCommentCommand", () => {
  it("allocates the next id and reserves the quick answer with the question", () => {
    const first = created();
    const second = accepted(
      decide({ type: "comment.create", commandId, threadId, anchor, text: "And?" }, first),
    );
    expect(second.comments[0]?.id).toBe("C2");
    expect(second.entries.map((entry) => [entry.kind, entry.ordinal, entry.status])).toEqual([
      ["question", 0, "complete"],
      ["answer", 1, "streaming"],
    ]);
    expect(second.effects.map((effect) => effect.type)).toEqual([
      "comment.quick-answer",
      "comment.check",
    ]);
  });

  it("rejects a comment on a message that is still streaming", () => {
    const result = decide(
      { type: "comment.create", commandId, threadId, anchor, text: "Why?" },
      undefined,
      { streaming: true },
    );
    expect(isCommentDecisionError(result) && result.reason).toMatch(/finish/);
  });

  it("rejects the comment past the thread's limit", () => {
    const comments = Array.from({ length: 500 }, (_, index) => ({
      ...created().comments[0]!,
      id: CommentId.make(`C${index + 1}`),
    }));
    const result = decide(
      { type: "comment.create", commandId, threadId, anchor, text: "Why?" },
      { comments, entries: [] },
    );
    expect(isCommentDecisionError(result) && result.reason).toMatch(/500 comments/);
  });

  it("reserves the answer to a reply after it and reopens a resolved comment", () => {
    const state = created();
    const resolved = {
      ...state,
      comments: state.comments.map((comment): Comment => ({ ...comment, state: "resolved" })),
    };
    const reply = accepted(
      decide(
        {
          type: "comment.reply",
          commandId,
          threadId,
          commentId: CommentId.make("C1"),
          text: "Go on",
          depth: "deep",
        },
        resolved,
      ),
    );
    expect(reply.comments[0]?.state).toBe("open");
    expect(reply.entries.map((entry) => [entry.kind, entry.ordinal, entry.answers])).toEqual([
      ["reply", 2, undefined],
      ["answer", 3, 2],
    ]);
    expect(reply.entries[1]?.depth).toBe("deep");
  });

  it("cancels a queued check when the comment is resolved", () => {
    const decision = accepted(
      decide(
        { type: "comment.resolve", commandId, threadId, commentId: CommentId.make("C1") },
        created(),
      ),
    );
    expect(decision.comments[0]?.state).toBe("resolved");
    expect(decision.comments[0]?.check.state).toBe("off");
  });

  it("writes only the reserved quick answer", () => {
    const state = created();
    const question = state.entries[0]!;
    const result = decide(
      {
        type: "comment.entry.write",
        commandId,
        threadId,
        entry: { ...question, kind: "answer", author: { kind: "quick", model: "m" } },
      },
      state,
    );
    expect(isCommentDecisionError(result)).toBe(true);
    const answer = state.entries[1]!;
    const written = accepted(
      decide(
        {
          type: "comment.entry.write",
          commandId,
          threadId,
          entry: { ...answer, status: "complete", text: "Because." },
        },
        state,
      ),
    );
    expect(written.entries[0]).toMatchObject({ ordinal: 1, status: "complete", text: "Because." });
  });

  it("accepts a verdict only from the comment's own running check", () => {
    const verdict = (from: ThreadId) =>
      ({
        type: "comment.verdict.record",
        commandId,
        threadId,
        commentId: CommentId.make("C1"),
        forkThreadId: from,
        verdict: "confirmed",
      }) as const;
    expect(
      isCommentDecisionError(decide(verdict(ThreadId.make("other")), running(created()))),
    ).toBe(true);
    expect(isCommentDecisionError(decide(verdict(forkThreadId), created()))).toBe(true);
    expect(
      accepted(decide(verdict(forkThreadId), running(created()))).comments[0]?.check.state,
    ).toBe("confirmed");
  });

  it("supersedes the quick answer with a revised one and marks the comment updated", () => {
    const state = running(created());
    const quick: CommentEntry = { ...state.entries[1]!, status: "complete", text: "Wrong." };
    const decision = accepted(
      decide(
        {
          type: "comment.verdict.record",
          commandId,
          threadId,
          commentId: CommentId.make("C1"),
          forkThreadId,
          verdict: "revised",
          answer: "Right.",
          note: "The code lives in a.ts.",
        },
        { ...state, entries: [state.entries[0]!, quick] },
      ),
    );
    expect(decision.entries[0]).toMatchObject({
      kind: "answer",
      ordinal: 2,
      answers: 0,
      supersedes: 1,
      text: "Right.",
      author: { kind: "check", threadId: forkThreadId },
    });
    expect(decision.comments[0]).toMatchObject({
      revisedAt: now,
      note: { text: "The code lives in a.ts." },
      check: { state: "revised" },
    });
  });
});
