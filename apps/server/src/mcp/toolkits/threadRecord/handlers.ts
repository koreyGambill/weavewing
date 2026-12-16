import { OrchestratorMcpFailure, type ThreadId, type ThreadRecordError } from "@weave/contracts";
import * as Effect from "effect/Effect";

import * as ThreadRecord from "../../../threadRecord/ThreadRecord.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { ThreadRecordToolkit } from "./tools.ts";

const failure = (error: ThreadRecordError) =>
  new OrchestratorMcpFailure({
    code: error.code === "storage" ? "orchestration_error" : "invalid_request",
    message: error.message,
  });

const callerThreadId = McpInvocationContext.McpInvocationContext.pipe(
  Effect.flatMap((scope) => McpInvocationContext.requireThreadScope(scope, "Thread record")),
  Effect.map((scope) => scope.thread.threadId),
);

/** The thread an override change acts on, by default the caller's, and the caller that makes it. */
const overrideTarget = (threadId: ThreadId | undefined) =>
  Effect.map(callerThreadId, (actor) => ({ target: threadId ?? actor, actor }));

export const layer = McpToolAccess.toLayer(ThreadRecordToolkit, {
  thread_record_read: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const threadId = yield* callerThreadId;
      const record = yield* ThreadRecord.ThreadRecord;
      return yield* record.read({ ...input, threadId }).pipe(Effect.mapError(failure));
    }),
  ),
  thread_record_add: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const threadId = yield* callerThreadId;
      const record = yield* ThreadRecord.ThreadRecord;
      return yield* record.add({ ...input, threadId }, "agent").pipe(Effect.mapError(failure));
    }),
  ),
  thread_record_revise: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const threadId = yield* callerThreadId;
      const record = yield* ThreadRecord.ThreadRecord;
      return yield* record.revise({ ...input, threadId }, "agent").pipe(Effect.mapError(failure));
    }),
  ),
  thread_record_retire: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const threadId = yield* callerThreadId;
      const record = yield* ThreadRecord.ThreadRecord;
      return yield* record.retire({ ...input, threadId }, "agent").pipe(Effect.mapError(failure));
    }),
  ),
  // Another thread is checked as any write to it is; the record keeps the caller as the actor.
  override_apply: McpToolAccess.writesThreads(
    (input) => [input.threadId],
    ({ threadId, ...input }) =>
      Effect.gen(function* () {
        const { target, actor } = yield* overrideTarget(threadId);
        const record = yield* ThreadRecord.ThreadRecord;
        return yield* record
          .applyOverride({ ...input, threadId: target }, actor)
          .pipe(Effect.mapError(failure));
      }),
  ),
  override_update: McpToolAccess.writesThreads(
    (input) => [input.threadId],
    ({ threadId, ...input }) =>
      Effect.gen(function* () {
        const { target, actor } = yield* overrideTarget(threadId);
        const record = yield* ThreadRecord.ThreadRecord;
        return yield* record
          .updateOverride({ ...input, threadId: target }, actor)
          .pipe(Effect.mapError(failure));
      }),
  ),
  override_end: McpToolAccess.writesThreads(
    (input) => [input.threadId],
    ({ threadId, ...input }) =>
      Effect.gen(function* () {
        const { target, actor } = yield* overrideTarget(threadId);
        const record = yield* ThreadRecord.ThreadRecord;
        return yield* record
          .endOverride({ ...input, threadId: target }, actor)
          .pipe(Effect.mapError(failure));
      }),
  ),
  thread_record_preview: McpToolAccess.readsAsCaller(() =>
    Effect.gen(function* () {
      const threadId = yield* callerThreadId;
      const record = yield* ThreadRecord.ThreadRecord;
      return yield* record.preview(threadId).pipe(Effect.mapError(failure));
    }),
  ),
});
