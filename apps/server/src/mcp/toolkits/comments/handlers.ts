import { OrchestratorMcpFailure } from "@weave/contracts";
import * as Effect from "effect/Effect";

import * as CommentService from "../../../comments/CommentService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { CommentToolkit } from "./tools.ts";

const toFailure = (error: CommentService.CommentServiceError) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message: error.reason });

export const layer = McpToolAccess.toLayer(CommentToolkit, {
  comment_answer: McpToolAccess.actsAsCaller(({ id, verdict, answer, note }) =>
    Effect.gen(function* () {
      const caller = yield* McpInvocationContext.McpInvocationContext;
      const scope = yield* McpInvocationContext.requireThreadScope(caller, "Comment answers");
      const comments = yield* CommentService.CommentService;
      const result = yield* comments
        .recordVerdict({
          callerThreadId: scope.thread.threadId,
          callerProviderSessionId: scope.thread.providerSessionId,
          commentId: id,
          verdict,
          answer,
          note,
        })
        .pipe(Effect.mapError(toFailure));
      return { id: result.commentId, state: result.state };
    }),
  ),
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
          quote: comment.anchor.text,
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
