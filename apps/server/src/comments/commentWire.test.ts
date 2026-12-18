import {
  CommandId,
  Comment,
  CommentEntry,
  MessageCommentAnchor,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
  commentEntryEventType,
  commentEventType,
  type OrchestrationV2AppThread,
  type OrchestrationV2ThreadProjection,
  type ThreadComments,
} from "@weave/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { withThreadComments } from "../orchestration-v2/ProjectionStore.ts";
import { decideCommentCommand, isCommentDecisionError } from "./commentDecisions.ts";

// The comment shapes clients from before diff comments decode, frozen at that release: message
// anchors only, and entries by the person, the quick answer or the check. Unknown event names
// are skipped; a known name must decode in full.
const Phase1Comment = Schema.Struct({ ...Comment.fields, anchor: MessageCommentAnchor });
const Phase1Entry = Schema.Struct({
  ...CommentEntry.fields,
  author: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("user") }),
    Schema.Struct({ kind: Schema.Literal("quick"), model: Schema.String }),
    Schema.Struct({ kind: Schema.Literal("check"), threadId: ThreadId }),
  ]),
});
const Phase1ThreadComments = Schema.Struct({
  comments: Schema.Array(Phase1Comment),
  entries: Schema.Array(Phase1Entry),
});
const decodePhase1ThreadComments = Schema.decodeUnknownSync(Phase1ThreadComments);
const phase1Payloads: Record<string, (payload: unknown) => unknown> = {
  "comment.updated": Schema.decodeUnknownSync(Phase1Comment),
  "comment-entry.updated": Schema.decodeUnknownSync(Phase1Entry),
};

function phase1Decode(event: { readonly type: string; readonly payload: unknown }) {
  const decode = phase1Payloads[event.type];
  if (decode === undefined) return "skipped";
  decode(event.payload);
  return "decoded";
}

const threadId = ThreadId.make("thread-owner");
const now = "2026-12-16T00:00:00.000Z";
const thread = {
  id: threadId,
  projectId: ProjectId.make("project-1"),
  deletedAt: null,
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
} as unknown as OrchestrationV2AppThread;
const messageAnchor = {
  kind: "message" as const,
  messageId: MessageId.make("message-1"),
  text: "the passage",
  start: 0,
  end: 11,
  prefix: "",
  suffix: "",
};
const diffAnchor = {
  kind: "diff" as const,
  target: {
    type: "pullRequest" as const,
    projectId: ProjectId.make("project-1"),
    repository: "acme/app",
    number: 412,
    headSha: "abc1234",
  },
  path: "src/a.ts",
  side: "new" as const,
  start: 3,
  end: 3,
  lines: "const a = 1;",
  before: "",
  after: "",
};

function decide(
  command: Parameters<typeof decideCommentCommand>[0]["command"],
  state: ThreadComments,
) {
  const decision = decideCommentCommand({
    command,
    thread,
    state,
    message: { id: messageAnchor.messageId, streaming: false } as never,
    now,
  });
  if (isCommentDecisionError(decision)) throw new Error(decision.reason);
  return decision;
}

/** The events the orchestrator emits for a decision. */
function events(decision: ReturnType<typeof decide>) {
  return [
    ...decision.comments.map((payload) => ({ type: commentEventType(payload.anchor), payload })),
    ...decision.entries.map((payload) => ({
      type: commentEntryEventType(
        decision.comments.find((comment) => comment.id === payload.commentId)!.anchor,
      ),
      payload,
    })),
  ];
}

describe("comment events and snapshots for clients from before diff comments", () => {
  const empty: ThreadComments = { comments: [], entries: [] };
  const message = decide(
    {
      type: "comment.create",
      commandId: CommandId.make("c1"),
      threadId,
      anchor: messageAnchor,
      text: "Why?",
    },
    empty,
  );
  const diff = decide(
    {
      type: "comment.create",
      commandId: CommandId.make("c2"),
      threadId,
      anchor: diffAnchor,
      text: "Why?",
    },
    { comments: [...message.comments], entries: [...message.entries] },
  );
  const agent = decide(
    {
      type: "comment.agent-post",
      commandId: CommandId.make("c3"),
      threadId,
      anchor: diffAnchor,
      text: "No timeout here.",
      runId: RunId.make("run-1"),
    },
    {
      comments: [...message.comments, ...diff.comments],
      entries: [...message.entries, ...diff.entries],
    },
  );

  it("decode message comments and skip diff and agent comments", () => {
    expect(events(message).map(phase1Decode)).toEqual(["decoded", "decoded", "decoded"]);
    expect(events(diff).map(phase1Decode)).toEqual(["skipped", "skipped", "skipped"]);
    expect(events(agent).map(phase1Decode)).toEqual(["skipped", "skipped"]);
  });

  it("keep diff comments out of the snapshot field they read", () => {
    const all: ThreadComments = {
      comments: [...message.comments, ...diff.comments, ...agent.comments],
      entries: [...message.entries, ...diff.entries, ...agent.entries],
    };
    const snapshot = withThreadComments({} as OrchestrationV2ThreadProjection, all);
    expect(decodePhase1ThreadComments(snapshot.comments).comments).toHaveLength(1);
    expect(snapshot.diffComments?.comments.map((comment) => comment.id)).toEqual(["C2", "C3"]);
  });
});
