import { OrchestratorMcpFailure } from "@weave/contracts";
import * as Effect from "effect/Effect";

import * as CommentService from "../../../comments/CommentService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import {
  CommentCheckToolkit,
  CommentPostToolkit,
  CommentReadToolkit,
  CommentRebuildToolkit,
} from "./tools.ts";

const toFailure = (error: CommentService.CommentServiceError) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message: error.reason });

export const layerCheck = McpToolAccess.toLayer(CommentCheckToolkit, {
  comment_answer: McpToolAccess.actsAsCaller(({ id, verdict, answer, note }) =>
    Effect.gen(function* () {
      const caller = yield* McpInvocationContext.McpInvocationContext;
      const scope = yield* McpInvocationContext.requireThreadScope(caller, "Comment answers");
      const comments = yield* CommentService.CommentService;
      const result = yield* comments
        .recordVerdict({
          callerThreadId: scope.thread.threadId,
          commentId: id,
          verdict,
          answer,
          note,
        })
        .pipe(Effect.mapError(toFailure));
      return { id: result.commentId, state: result.state };
    }),
  ),
});

export const layerRead = McpToolAccess.toLayer(CommentReadToolkit, {
  comment_read: McpToolAccess.actsAsCaller(({ ids, open }) =>
    Effect.gen(function* () {
      const caller = yield* McpInvocationContext.McpInvocationContext;
      const scope = yield* McpInvocationContext.requireThreadScope(caller, "Comments");
      const comments = yield* CommentService.CommentService;
      const results = yield* comments
        .read({ callerThreadId: scope.thread.threadId, ids, open })
        .pipe(Effect.mapError(toFailure));
      return {
        comments: results.map(({ comment, entries }) => ({
          id: comment.id,
          state: comment.state,
          quote:
            comment.anchor.kind === "message"
              ? comment.anchor.text
              : `${comment.anchor.path} L${comment.anchor.start}-L${comment.anchor.end}\n${comment.anchor.lines}`,
          absorbedBy: comment.absorbed?.baseId ?? null,
          check: comment.check.state,
          note: comment.note?.text ?? null,
          entries: entries.map((entry) => ({
            ordinal: entry.ordinal,
            kind: entry.kind,
            author: entry.author.kind,
            status: entry.status,
            text: entry.text,
          })),
        })),
      };
    }),
  ),
});

export const layerRebuild = McpToolAccess.toLayer(CommentRebuildToolkit, {
  comment_rebuild_complete: McpToolAccess.actsAsCaller(({ absorbed, digest, guideEdits }) =>
    Effect.gen(function* () {
      const caller = yield* McpInvocationContext.McpInvocationContext;
      const scope = yield* McpInvocationContext.requireThreadScope(caller, "Comment rebuilds");
      const comments = yield* CommentService.CommentService;
      return yield* comments
        .completeRebuild({
          callerThreadId: scope.thread.threadId,
          absorbed,
          digest,
          guideEdits: guideEdits ?? [],
        })
        .pipe(Effect.mapError(toFailure));
    }),
  ),
});

export const layerPost = McpToolAccess.toLayer(CommentPostToolkit, {
  comment_post: McpToolAccess.actsAsCaller(({ path, start, end, lines, text, pullRequest }) =>
    Effect.gen(function* () {
      const caller = yield* McpInvocationContext.McpInvocationContext;
      const scope = yield* McpInvocationContext.requireThreadScope(caller, "Comments");
      const comments = yield* CommentService.CommentService;
      return yield* comments
        .post({ callerThreadId: scope.thread.threadId, path, start, end, lines, text, pullRequest })
        .pipe(Effect.mapError(toFailure));
    }),
  ),
});
