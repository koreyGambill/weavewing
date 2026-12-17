import { OrchestratorMcpFailure, type ThreadRecordError } from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as AutomationLimits from "../../../scheduledTasks/AutomationLimits.ts";
import * as OverrideSteering from "../../../threadRecord/overrideSteering.ts";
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
  override_apply: McpToolAccess.actsAsCaller(({ sendImmediately, ...input }) =>
    Effect.gen(function* () {
      const threadId = yield* callerThreadId;
      const record = yield* ThreadRecord.ThreadRecord;
      const entry = yield* record
        .applyOverride({ ...input, threadId })
        .pipe(Effect.mapError(failure));
      if (sendImmediately !== true) return entry;
      const limits = yield* Effect.serviceOption(AutomationLimits.AutomationLimits);
      const immediateDelivery = yield* McpToolAccess.withThreadSendCheck((admit) =>
        OverrideSteering.steerOverride(entry, {
          skipThreadId: threadId,
          admit: (target) =>
            admit(target).pipe(
              Effect.andThen(
                Option.isSome(limits)
                  ? limits.value.admitSend({ callerThreadId: threadId, targetThreadId: target })
                  : Effect.void,
              ),
            ),
        }),
      ).pipe(
        Effect.mapError((error) => (error._tag === "ThreadRecordError" ? failure(error) : error)),
      );
      return { ...entry, immediateDelivery };
    }),
  ),
  override_update: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const threadId = yield* callerThreadId;
      const record = yield* ThreadRecord.ThreadRecord;
      return yield* record.updateOverride({ ...input, threadId }).pipe(Effect.mapError(failure));
    }),
  ),
  override_end: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const threadId = yield* callerThreadId;
      const record = yield* ThreadRecord.ThreadRecord;
      return yield* record.endOverride({ ...input, threadId }).pipe(Effect.mapError(failure));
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
