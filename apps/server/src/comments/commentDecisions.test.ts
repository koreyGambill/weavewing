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
  holdsCheckSlot,
  isCommentDecisionError,
  verdictTurn,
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

const turn = MessageId.make("fork-turn-1");

const running = (state: ThreadComments, ordinal = 0, messageId = turn): ThreadComments => ({
  ...state,
  comments: state.comments.map((comment): Comment => ({
    ...comment,
    check: { state: "running", forkThreadId, ordinal, messageId, updatedAt: now },
  })),
});

const verdictCommand = (
  input: Partial<Extract<CommentCommand, { readonly type: "comment.verdict.record" }>> = {},
) =>
  ({
    type: "comment.verdict.record",
    commandId,
    threadId,
    commentId: CommentId.make("C1"),
    forkThreadId,
    messageId: turn,
    ordinal: 0,
    verdict: "confirmed",
    ...input,
  }) as const;

const apply = (state: ThreadComments, decision: CommentDecision): ThreadComments => ({
  comments: state.comments.map(
    (comment) => decision.comments.find((next) => next.id === comment.id) ?? comment,
  ),
  entries: [
    ...state.entries.map(
      (entry) =>
        decision.entries.find(
          (next) => next.commentId === entry.commentId && next.ordinal === entry.ordinal,
        ) ?? entry,
    ),
    ...decision.entries.filter(
      (next) =>
        !state.entries.some(
          (entry) => entry.commentId === next.commentId && entry.ordinal === next.ordinal,
        ),
    ),
  ],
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
    expect(
      isCommentDecisionError(
        decide(verdictCommand({ forkThreadId: ThreadId.make("other") }), running(created())),
      ),
    ).toBe(true);
    expect(isCommentDecisionError(decide(verdictCommand(), created()))).toBe(true);
    expect(accepted(decide(verdictCommand(), running(created()))).comments[0]?.check.state).toBe(
      "confirmed",
    );
  });

  it("keeps a running check's claim when the person replies, so a late verdict answers its own question", () => {
    const replied = apply(
      running(created()),
      accepted(
        decide(
          {
            type: "comment.reply",
            commandId,
            threadId,
            commentId: CommentId.make("C1"),
            text: "And then?",
            depth: "short",
          },
          running(created()),
        ),
      ),
    );
    expect(replied.comments[0]?.check).toMatchObject({
      state: "running",
      messageId: turn,
      ordinal: 0,
      next: { ordinal: 2, requested: false },
    });
    const verdict = accepted(
      decide(verdictCommand({ verdict: "revised", answer: "Fixed." }), replied),
    );
    expect(verdict.entries[0]).toMatchObject({ kind: "answer", answers: 0, supersedes: 1 });
    // The turn that gave the verdict is still running, so it keeps its claim and its slot.
    expect(verdict.comments[0]?.check).toMatchObject({
      state: "revised",
      messageId: turn,
      ordinal: 0,
      next: { ordinal: 2, requested: false },
    });
    expect(verdict.effects).toEqual([]);
    const after = apply(replied, verdict);
    expect(holdsCheckSlot(after.comments[0]!)).toBe(true);
    // The same turn cannot answer again, and no turn can answer for the reply before its claim.
    expect(isCommentDecisionError(decide(verdictCommand(), after))).toBe(true);
    expect(isCommentDecisionError(decide(verdictCommand({ ordinal: 2 }), after))).toBe(true);
    // The run's end frees the slot and queues the reply, keeping the verdict.
    const ended = accepted(
      decide(
        {
          type: "comment.check.settle",
          commandId,
          threadId,
          commentId: CommentId.make("C1"),
          messageId: turn,
          outcome: "no-verdict",
        },
        after,
      ),
    );
    expect(ended.comments[0]?.check).toMatchObject({ state: "queued", ordinal: 2 });
    expect(ended.comments[0]?.check).not.toHaveProperty("messageId");
    expect(ended.effects).toEqual([{ type: "comment.check", commentId: "C1", ordinal: 2 }]);
    expect(holdsCheckSlot(apply(after, ended).comments[0]!)).toBe(false);
  });

  it("keeps a verdict and frees the slot when the verdict's run ends", () => {
    const answered = apply(
      running(created()),
      accepted(decide(verdictCommand(), running(created()))),
    );
    expect(answered.comments[0]?.check).toMatchObject({ state: "confirmed", messageId: turn });
    const ended = accepted(
      decide(
        {
          type: "comment.check.settle",
          commandId,
          threadId,
          commentId: CommentId.make("C1"),
          messageId: turn,
          outcome: "failed",
        },
        answered,
      ),
    ).comments[0]?.check;
    expect(ended?.state).toBe("confirmed");
    expect(ended).not.toHaveProperty("messageId");
    expect(ended).not.toHaveProperty("reason");
  });

  it("waits for the verdict's run to end before checking a reply or a retry made after it", () => {
    const answered = apply(
      running(created()),
      accepted(decide(verdictCommand(), running(created()))),
    );
    const reply = accepted(
      decide(
        {
          type: "comment.reply",
          commandId,
          threadId,
          commentId: CommentId.make("C1"),
          text: "And then?",
          depth: "short",
        },
        answered,
      ),
    );
    expect(reply.comments[0]?.check).toMatchObject({
      state: "confirmed",
      messageId: turn,
      next: { ordinal: 2, requested: false },
    });
    expect(reply.effects).toEqual([{ type: "comment.quick-answer", commentId: "C1", ordinal: 2 }]);
    const retry = accepted(
      decide(
        { type: "comment.check.retry", commandId, threadId, commentId: CommentId.make("C1") },
        answered,
      ),
    );
    expect(retry.comments[0]?.check).toMatchObject({
      state: "confirmed",
      messageId: turn,
      next: { ordinal: 0, requested: true },
    });
    expect(retry.effects).toEqual([]);
  });

  it("refuses a verdict or run end from any turn but the claimed one", () => {
    const state = running(created());
    const earlier = MessageId.make("fork-turn-0");
    expect(isCommentDecisionError(decide(verdictCommand({ messageId: earlier }), state))).toBe(
      true,
    );
    const settle = (messageId: MessageId) =>
      decide(
        {
          type: "comment.check.settle",
          commandId,
          threadId,
          commentId: CommentId.make("C1"),
          messageId,
          outcome: "no-verdict",
        },
        state,
      );
    expect(accepted(settle(earlier)).comments).toEqual([]);
    expect(accepted(settle(turn)).comments[0]?.check.state).toBe("no-verdict");
  });

  it("marks a running check waiting for an approval and clears it when the turn resumes", () => {
    const state = running(created());
    const settle = (outcome: "waiting" | "resumed", messageId: MessageId = turn) =>
      decide(
        {
          type: "comment.check.settle",
          commandId,
          threadId,
          commentId: CommentId.make("C1"),
          messageId,
          outcome,
        },
        state,
      );
    const waiting = accepted(settle("waiting")).comments[0]?.check;
    expect(waiting).toMatchObject({ state: "running", waiting: true, messageId: turn });
    expect(accepted(settle("waiting", MessageId.make("fork-turn-0"))).comments).toEqual([]);
    const resumed = apply(state, accepted(settle("waiting")));
    const cleared = accepted(
      decide(
        {
          type: "comment.check.settle",
          commandId,
          threadId,
          commentId: CommentId.make("C1"),
          messageId: turn,
          outcome: "resumed",
        },
        resumed,
      ),
    ).comments[0]?.check;
    expect(cleared?.state).toBe("running");
    expect(cleared).not.toHaveProperty("waiting");
  });

  it("claims a queued check stored without an ordinal for the newest question", () => {
    const state = created();
    const legacy: ThreadComments = {
      ...state,
      comments: state.comments.map((comment): Comment => {
        const { ordinal: _ordinal, ...check } = comment.check;
        return { ...comment, check: { ...check, state: "queued" } };
      }),
    };
    const start = (ordinal: number) =>
      decide(
        {
          type: "comment.check.start",
          commandId,
          threadId,
          commentId: CommentId.make("C1"),
          ordinal,
          forkThreadId,
          messageId: turn,
          readThrough: now,
        },
        legacy,
      );
    expect(accepted(start(0)).comments[0]?.check).toMatchObject({
      state: "running",
      ordinal: 0,
      messageId: turn,
    });
    expect(accepted(start(2)).comments).toEqual([]);
  });

  it("keeps every note a check writes", () => {
    const first = running(created());
    const noted = apply(first, accepted(decide(verdictCommand({ note: "First fact." }), first)));
    const again = running(noted, 0, MessageId.make("fork-turn-2"));
    const second = accepted(
      decide(
        verdictCommand({ messageId: MessageId.make("fork-turn-2"), note: "Second fact." }),
        again,
      ),
    );
    const notes = apply(again, second).entries.filter((entry) => entry.kind === "note");
    expect(notes.map((entry) => entry.text)).toEqual(["First fact.", "Second fact."]);
  });

  it("caps replies on one comment", () => {
    let state = created();
    for (let reply = 0; reply < 50; reply++)
      state = apply(
        state,
        accepted(
          decide(
            {
              type: "comment.reply",
              commandId,
              threadId,
              commentId: CommentId.make("C1"),
              text: `Reply ${reply}`,
              depth: "short",
            },
            state,
          ),
        ),
      );
    const over = decide(
      {
        type: "comment.reply",
        commandId,
        threadId,
        commentId: CommentId.make("C1"),
        text: "One more",
        depth: "short",
      },
      state,
    );
    expect(isCommentDecisionError(over) && over.reason).toMatch(/50 replies/);
  });

  it("supersedes the quick answer with a revised one and marks the comment updated", () => {
    const state = running(created());
    const quick: CommentEntry = { ...state.entries[1]!, status: "complete", text: "Wrong." };
    const decision = accepted(
      decide(
        verdictCommand({ verdict: "revised", answer: "Right.", note: "The code lives in a.ts." }),
        { ...state, entries: [state.entries[0]!, quick] },
      ),
    );
    expect(decision.entries[1]).toMatchObject({ kind: "note", text: "The code lives in a.ts." });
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

describe("verdictTurn", () => {
  const comment = running(created()).comments[0]!;
  const claimedRun = { userMessageId: turn };

  it("names the claimed turn when the calling session is running it", () => {
    expect(
      verdictTurn({
        comment,
        callerProviderSessionId: "session-1",
        run: claimedRun,
        runProviderSessionId: "session-1",
      }),
    ).toEqual({ messageId: turn, ordinal: 0 });
  });

  it("names no turn for another session, an unclaimed run or no running run", () => {
    const base = { comment, callerProviderSessionId: "session-1" };
    expect(verdictTurn({ ...base, run: claimedRun, runProviderSessionId: "session-2" })).toBeNull();
    expect(
      verdictTurn({
        ...base,
        run: { userMessageId: MessageId.make("fork-turn-0") },
        runProviderSessionId: "session-1",
      }),
    ).toBeNull();
    expect(verdictTurn({ ...base, run: undefined, runProviderSessionId: undefined })).toBeNull();
  });
});
