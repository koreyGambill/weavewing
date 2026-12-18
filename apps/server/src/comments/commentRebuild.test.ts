import {
  CommandId,
  CommentBaseId,
  CommentId,
  ProjectId,
  RunId,
  ThreadId,
  upsertThreadComment,
  upsertThreadCommentBase,
  upsertThreadCommentEntry,
  type Comment,
  type CommentEntry,
  type DiffCommentAnchor,
  type OrchestrationV2AppThread,
  type ThreadComments,
} from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  type CommentCommand,
  type CommentDecision,
  decideCommentCommand,
  isCommentDecisionError,
  nextRebuildBaseId,
  rebuildCandidates,
} from "./commentDecisions.ts";
import {
  assembleCommentLedger,
  renderQuickAnswerPrompt,
  renderRebuildPrompt,
} from "./commentPrompts.ts";

const threadId = ThreadId.make("thread-owner");
const now = "2026-12-16T00:00:00.000Z";
const thread = {
  id: threadId,
  projectId: ProjectId.make("project-1"),
  deletedAt: null,
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
} as unknown as OrchestrationV2AppThread;

let commandCount = 0;
const commandId = () => CommandId.make(`command-${++commandCount}`);

const diffAnchor = (line: number): DiffCommentAnchor => ({
  kind: "diff",
  target: {
    type: "pullRequest",
    projectId: ProjectId.make("project-1"),
    repository: "acme/app",
    number: 412,
    headSha: "abc1234",
  },
  path: "src/session/refresh.ts",
  side: "new",
  start: line,
  end: line,
  lines: `line ${line}`,
  before: "",
  after: "",
});

function decide(command: CommentCommand, state: ThreadComments) {
  return decideCommentCommand({ command, thread, state, message: null, now });
}

it("rejects a client-set Git revision on a workspace comment", () => {
  const result = decide(
    {
      type: "comment.create",
      commandId: commandId(),
      threadId,
      anchor: {
        ...diffAnchor(1),
        target: { type: "workspace", scope: "workspace", revision: { commitSha: "a".repeat(40) } },
      },
      text: "Why?",
    },
    { comments: [], entries: [] },
  );
  expect(isCommentDecisionError(result) ? result.reason : "").toContain("Only the server");
});

function accepted(result: ReturnType<typeof decide>): CommentDecision {
  if (isCommentDecisionError(result)) throw new Error(`rejected: ${result.reason}`);
  return result;
}

function apply(state: ThreadComments, decision: CommentDecision): ThreadComments {
  let next = state;
  for (const comment of decision.comments) next = upsertThreadComment(next, comment);
  for (const entry of decision.entries) next = upsertThreadCommentEntry(next, entry);
  for (const base of decision.bases ?? []) next = upsertThreadCommentBase(next, base);
  return next;
}

/** Runs a command and applies what it decides, as the event sink would. */
const run = (state: ThreadComments, command: CommentCommand) =>
  apply(state, accepted(decide(command, state)));

/** The quick answer finished and the check confirmed it, so the comment is settled. */
function settle(state: ThreadComments, id: CommentId): ThreadComments {
  let next = state;
  for (const entry of state.entries.filter((candidate) => candidate.commentId === id))
    if (entry.status === "streaming")
      next = upsertThreadCommentEntry(next, {
        ...entry,
        status: "complete",
        text: `answer [${id}:${entry.ordinal}]`,
      });
  const comment = next.comments.find((candidate) => candidate.id === id)!;
  const { messageId: _messageId, next: _next, ...check } = comment.check;
  return upsertThreadComment(next, { ...comment, check: { ...check, state: "confirmed" } });
}

function ask(state: ThreadComments, line: number): { state: ThreadComments; id: CommentId } {
  const next = run(state, {
    type: "comment.create",
    commandId: commandId(),
    threadId,
    anchor: diffAnchor(line),
    text: `question on line ${line}.`,
  });
  return { state: next, id: next.comments.at(-1)!.id };
}

function startRebuild(state: ThreadComments, minimum = 8) {
  return decide(
    {
      type: "comment-base.rebuild.start",
      commandId: commandId(),
      threadId,
      baseId: nextRebuildBaseId(state.bases ?? []),
      minimum,
      overBudget: false,
    },
    state,
  );
}

const complete = (state: ThreadComments, attempt: number, absorbed: ReadonlyArray<CommentId>) =>
  decide(
    {
      type: "comment-base.rebuild.complete",
      commandId: commandId(),
      threadId,
      baseId: state.bases!.find((base) => base.status === "rebuilding")!.id,
      attempt,
      guideRevisions: [],
      absorbed,
      digest: `digest ${attempt}`,
    },
    state,
  );

const rebuildingBase = (state: ThreadComments) =>
  state.bases?.find((base) => base.status === "rebuilding");

/** Every entry is covered by exactly one place: a rebuild that absorbed it, or the ledger. */
function expectNothingLost(state: ThreadComments) {
  const ledger = assembleCommentLedger({
    comments: state.comments,
    entries: state.entries,
    newest: null,
    budgetChars: Number.POSITIVE_INFINITY,
  });
  for (const entry of state.entries) {
    if (entry.text === "") continue;
    const comment = state.comments.find((candidate) => candidate.id === entry.commentId)!;
    const absorbed = entry.ordinal <= (comment.absorbed?.through ?? -1);
    expect({
      entry: `${entry.commentId}:${entry.ordinal}`,
      inLedger: ledger.includes(entry.text),
    }).toEqual({
      entry: `${entry.commentId}:${entry.ordinal}`,
      inLedger: !absorbed,
    });
  }
}

describe("comment rebuilds", () => {
  it("absorb every settled comment once and keep what arrives during a rebuild for the next ledger", () => {
    let state: ThreadComments = { comments: [], entries: [] };
    const ids: Array<CommentId> = [];
    for (let line = 1; line <= 9; line++) {
      const asked = ask(state, line);
      ids.push(asked.id);
      state = line === 9 ? asked.state : settle(asked.state, asked.id);
    }
    // C9's quick answer is still streaming and its check queued, so it waits.
    expect(rebuildCandidates(state).map((item) => item.commentId)).toEqual(ids.slice(0, 8));
    expect(isCommentDecisionError(startRebuild(state))).toBe(false);
    state = apply(state, accepted(startRebuild(state)));
    const frozen = rebuildingBase(state)!;
    expect(frozen.absorbing.map((item) => item.commentId)).toEqual(ids.slice(0, 8));

    // While it runs: a reply to an absorbing comment, a new comment, and C9 settles.
    state = run(state, {
      type: "comment.reply",
      commandId: commandId(),
      threadId,
      commentId: ids[1]!,
      text: "a reply during the rebuild",
      depth: "short",
    });
    state = settle(state, ids[1]!);
    const late = ask(state, 10);
    state = settle(late.state, late.id);
    state = settle(state, ids[8]!);
    // A second rebuild cannot start while one runs.
    expect(accepted(startRebuild(state, 1)).bases).toBeUndefined();

    expect(isCommentDecisionError(complete(state, 1, [...ids.slice(0, 8), ids[0]!]))).toBe(true);
    const wrong = complete(state, 1, [...ids.slice(0, 7), ids[8]!]);
    expect(isCommentDecisionError(wrong) ? wrong.reason : "").toBe(
      `absorbed must list each of the 8 comments in this rebuild once. Missing: ${ids[7]}. Not in this rebuild: ${ids[8]}.`,
    );
    state = apply(state, accepted(complete(state, 1, ids.slice(0, 8))));
    expect(state.bases).toMatchObject([{ id: "B1", status: "ready", digest: "digest 1" }]);
    expectNothingLost(state);

    // The reply, the comment asked during the rebuild and C9 are what the next rebuild takes.
    expect(rebuildCandidates(state)).toEqual([
      { commentId: ids[1], through: 3 },
      { commentId: ids[8], through: 1 },
      { commentId: late.id, through: 1 },
    ]);
    state = apply(state, accepted(startRebuild(state, 1)));
    expect(rebuildingBase(state)?.id).toBe("B2");
    state = apply(state, accepted(complete(state, 1, [ids[1]!, ids[8]!, late.id])));
    expectNothingLost(state);
    expect(state.comments.find((comment) => comment.id === ids[1])?.absorbed).toEqual({
      baseId: "B2",
      through: 3,
    });
    // Nothing is left to absorb, so nothing is absorbed twice.
    expect(rebuildCandidates(state)).toEqual([]);
  });

  it("keeps late notes in the next ledger and omits absorbed notes beside later replies", () => {
    const asked = ask({ comments: [], entries: [] }, 1);
    let state = settle(asked.state, asked.id);
    state = apply(state, accepted(startRebuild(state, 1)));
    const base = rebuildingBase(state)!;
    const note = { text: "A note added after the rebuild started.", updatedAt: base.updatedAt };
    state = upsertThreadComment(state, { ...state.comments[0]!, note });
    state = upsertThreadCommentEntry(state, {
      ...state.entries[0]!,
      ordinal: 2,
      kind: "note",
      author: { kind: "check", threadId },
      text: note.text,
    });
    expect(
      renderRebuildPrompt({
        baseId: base.id,
        digest: "",
        comments: state.comments,
        entries: state.entries,
        absorbing: base.absorbing,
        guides: [],
      }),
    ).not.toContain(note.text);

    state = apply(state, accepted(complete(state, 1, [asked.id])));
    expectNothingLost(state);
    state = apply(state, accepted(startRebuild(state, 1)));
    state = apply(state, accepted(complete(state, 1, [asked.id])));
    state = run(state, {
      type: "comment.reply",
      commandId: commandId(),
      threadId,
      commentId: asked.id,
      text: "A later reply on the same comment.",
      depth: "short",
    });
    expectNothingLost(state);
    const ledger = assembleCommentLedger({
      comments: state.comments,
      entries: state.entries,
      newest: asked.id,
    });
    const quickPrompt = renderQuickAnswerPrompt({
      conversation: null,
      earlier: [],
      comment: state.comments[0]!,
      entries: state.entries,
      asked: state.entries.findLast((entry) => entry.kind === "reply")!,
      passage: "",
    });
    for (const prompt of [ledger, quickPrompt]) {
      expect(prompt).toContain("question on line 1.");
      expect(prompt).toContain("A later reply on the same comment.");
      expect(prompt).not.toContain(note.text);
    }
  });

  it("refuse completion from a stale attempt", () => {
    let state: ThreadComments = { comments: [], entries: [] };
    for (let line = 1; line <= 5; line++) {
      const asked = ask(state, line);
      state = settle(asked.state, asked.id);
    }
    state = apply(state, accepted(startRebuild(state, 5)));
    const ids = state.comments.map((comment) => comment.id);
    const stale = decide(
      {
        type: "comment-base.rebuild.complete",
        commandId: commandId(),
        threadId,
        baseId: CommentBaseId.make("B1"),
        attempt: 0,
        guideRevisions: [],
        absorbed: ids,
        digest: "late",
      },
      state,
    );
    expect(isCommentDecisionError(stale)).toBe(true);
    expect(isCommentDecisionError(complete(state, 1, ids))).toBe(false);
  });

  it("retry a failed base with the same frozen entries", () => {
    let state: ThreadComments = { comments: [], entries: [] };
    for (let line = 1; line <= 5; line++) {
      const asked = ask(state, line);
      state = settle(asked.state, asked.id);
    }
    state = apply(state, accepted(startRebuild(state, 5)));
    // A settle naming another attempt changes nothing.
    expect(
      accepted(
        decide(
          {
            type: "comment-base.rebuild.settle",
            commandId: commandId(),
            threadId,
            baseId: CommentBaseId.make("B1"),
            attempt: 9,
            reason: "ended",
          },
          state,
        ),
      ).bases,
    ).toBeUndefined();
    state = run(state, {
      type: "comment-base.rebuild.settle",
      commandId: commandId(),
      threadId,
      baseId: CommentBaseId.make("B1"),
      attempt: 1,
      reason: "The rebuild ended without recording its digest.",
    });
    expect(state.bases).toMatchObject([{ id: "B1", status: "failed", attempts: 1 }]);
    expect(
      accepted(
        decide({ type: "comment-base.rebuild.retry", commandId: commandId(), threadId }, state),
      ).effects,
    ).toEqual([{ type: "comment-base.rebuild" }]);
    const late = ask(state, 6);
    state = settle(late.state, late.id);
    state = apply(state, accepted(startRebuild(state, 1)));
    expect(state.bases).toMatchObject([{ id: "B1", status: "rebuilding", attempts: 2 }]);
    expect(rebuildingBase(state)?.absorbing).toHaveLength(5);
  });

  it("wait for the threshold unless the ledger is over budget", () => {
    let state: ThreadComments = { comments: [], entries: [] };
    const asked = ask(state, 1);
    state = settle(asked.state, asked.id);
    expect(accepted(startRebuild(state)).bases).toBeUndefined();
    const overBudget = accepted(
      decide(
        {
          type: "comment-base.rebuild.start",
          commandId: commandId(),
          threadId,
          baseId: CommentBaseId.make("B1"),
          minimum: 8,
          overBudget: true,
        },
        state,
      ),
    );
    expect(overBudget.bases?.[0]?.absorbing).toEqual([{ commentId: asked.id, through: 1 }]);
  });

  it("show the digest and leave absorbed entries out of later ledgers", () => {
    let state: ThreadComments = { comments: [], entries: [] };
    for (let line = 1; line <= 5; line++) {
      const asked = ask(state, line);
      state = settle(asked.state, asked.id);
    }
    state = apply(state, accepted(startRebuild(state, 5)));
    const prompt = renderRebuildPrompt({
      baseId: "B1",
      digest: "",
      comments: state.comments,
      entries: state.entries,
      absorbing: rebuildingBase(state)!.absorbing,
      guides: [],
    });
    for (const comment of state.comments) expect(prompt).toContain(`(${comment.id},`);
    state = apply(
      state,
      accepted(
        complete(
          state,
          1,
          state.comments.map((comment) => comment.id),
        ),
      ),
    );
    const next = ask(state, 6);
    const base = state.bases![0]!;
    const ledger = assembleCommentLedger({
      comments: next.state.comments,
      entries: next.state.entries,
      newest: next.id,
      digest: { text: base.digest, updatedAt: base.updatedAt },
    });
    expect(ledger).toContain("<digest>\ndigest 1\n</digest>");
    expect(ledger).not.toContain("question on line 1.");
    expect(ledger).toContain("question on line 6.");
  });
});

describe("agent comments", () => {
  const post = (state: ThreadComments, runId: string) =>
    decide(
      {
        type: "comment.agent-post",
        commandId: commandId(),
        threadId,
        anchor: diffAnchor(3),
        text: "This fetch has no timeout.",
        runId: RunId.make(runId),
      },
      state,
    );

  it("posts without a quick answer or a check, as the agent's own statement", () => {
    const decision = accepted(post({ comments: [], entries: [] }, "run-1"));
    expect(decision.effects).toEqual([]);
    expect(decision.comments[0]).toMatchObject({
      author: { kind: "agent", runId: "run-1" },
      check: { state: "off" },
    });
    expect(decision.entries).toMatchObject([
      {
        ordinal: 0,
        kind: "question",
        author: { kind: "agent" },
        text: "This fetch has no timeout.",
      },
    ]);
  });

  it("gets both tiers once a person replies", () => {
    const state = apply(
      { comments: [], entries: [] },
      accepted(post({ comments: [], entries: [] }, "run-1")),
    );
    const reply = accepted(
      decide(
        {
          type: "comment.reply",
          commandId: commandId(),
          threadId,
          commentId: CommentId.make("C1"),
          text: "Does anything bound it?",
          depth: "short",
        },
        state,
      ),
    );
    expect(reply.effects.map((effect) => effect.type)).toEqual([
      "comment.quick-answer",
      "comment.check",
    ]);
  });

  it("refuses a sixth post from one run and accepts the next run's", () => {
    let state: ThreadComments = { comments: [], entries: [] };
    for (let index = 0; index < 5; index++) state = apply(state, accepted(post(state, "run-1")));
    const sixth = post(state, "run-1");
    expect(isCommentDecisionError(sixth) ? sixth.reason : "").toBe(
      "This turn already posted 5 comments, the most one turn may post.",
    );
    expect(isCommentDecisionError(post(state, "run-2"))).toBe(false);
  });

  it("refuses posts in a hidden thread", () => {
    const hidden = {
      ...thread,
      lineage: { ...thread.lineage, sideChat: true },
    } as OrchestrationV2AppThread;
    const result = decideCommentCommand({
      command: {
        type: "comment.agent-post",
        commandId: commandId(),
        threadId,
        anchor: diffAnchor(3),
        text: "x",
        runId: RunId.make("run-1"),
      },
      thread: hidden,
      state: { comments: [], entries: [] },
      message: null,
      now,
    });
    expect(isCommentDecisionError(result)).toBe(true);
  });
});

describe("diff comments", () => {
  it("refuse a pull request target in another project", () => {
    const anchor = diffAnchor(4);
    const result = decide(
      {
        type: "comment.create",
        commandId: commandId(),
        threadId,
        anchor: {
          ...anchor,
          target: { ...anchor.target, projectId: ProjectId.make("someone-elses-project") },
        } as DiffCommentAnchor,
        text: "Why?",
      },
      { comments: [], entries: [] },
    );
    expect(isCommentDecisionError(result) ? result.reason : "").toBe(
      "A pull request comment must name the thread's own project.",
    );
  });

  it("are created without a message and start both tiers", () => {
    const decision = accepted(
      decide(
        {
          type: "comment.create",
          commandId: commandId(),
          threadId,
          anchor: diffAnchor(4),
          text: "Why?",
        },
        { comments: [], entries: [] },
      ),
    );
    expect(decision.comments[0]?.anchor).toMatchObject({
      kind: "diff",
      path: "src/session/refresh.ts",
    });
    expect(decision.effects.map((effect) => effect.type)).toEqual([
      "comment.quick-answer",
      "comment.check",
    ]);
  });
});

// Keep the fixture types honest for readers of the helpers above.
export type { Comment, CommentEntry };
