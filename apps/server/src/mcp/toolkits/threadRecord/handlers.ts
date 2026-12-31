import { OrchestratorMcpFailure, type ThreadId, type ThreadRecordError } from "@weave/contracts";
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

/**
 * The thread an override change acts on, by default the caller's, the caller that makes it, and
 * whether it may reach every thread in a project or here, as a change to the environment may.
 */
const overrideTarget = (threadId: ThreadId | undefined) =>
  Effect.all({
    actor: callerThreadId,
    beyondThread: Effect.exit(
      McpToolAccess.environmentWriteAccess("change an override that reaches beyond one thread"),
    ),
  }).pipe(
    Effect.map(({ actor, beyondThread }) => ({ target: threadId ?? actor, actor, beyondThread })),
  );

export const layer = McpToolAccess.toLayer(ThreadRecordToolkit, {
  thread_record_read: McpToolAccess.readsAsCallerOfOthers((input) =>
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
  // Another thread is checked as any write to it is, and a project or everywhere scope as a change
  // to this environment; the record keeps the caller as the actor, and an immediate send skips it.
  override_apply: McpToolAccess.writesThreads(
    (input) => [input.threadId],
    ({ threadId, sendImmediately, ...input }) =>
      Effect.gen(function* () {
        const { target, actor, beyondThread } = yield* overrideTarget(threadId);
        const record = yield* ThreadRecord.ThreadRecord;
        const entry = yield* record
          .applyOverride({ ...input, threadId: target }, actor, beyondThread)
          .pipe(Effect.catchTags({ ThreadRecordError: (error) => Effect.fail(failure(error)) }));
        if (sendImmediately !== true) return entry;
        const limits = yield* Effect.serviceOption(AutomationLimits.AutomationLimits);
        const immediateDelivery = yield* McpToolAccess.withThreadSendCheck((admit) =>
          OverrideSteering.steerOverride(entry, {
            skipThreadId: actor,
            admit: (thread) =>
              admit(thread).pipe(
                Effect.andThen(
                  Option.isSome(limits)
                    ? limits.value.admitSend({ callerThreadId: actor, targetThreadId: thread })
                    : Effect.void,
                ),
              ),
          }),
        ).pipe(Effect.catchTags({ ThreadRecordError: (error) => Effect.fail(failure(error)) }));
        return { ...entry, immediateDelivery };
      }),
  ),
  override_update: McpToolAccess.writesThreads(
    (input) => [input.threadId],
    ({ threadId, ...input }) =>
      Effect.gen(function* () {
        const { target, actor, beyondThread } = yield* overrideTarget(threadId);
        const record = yield* ThreadRecord.ThreadRecord;
        return yield* record
          .updateOverride({ ...input, threadId: target }, actor, beyondThread)
          .pipe(Effect.catchTags({ ThreadRecordError: (error) => Effect.fail(failure(error)) }));
      }),
  ),
  override_end: McpToolAccess.writesThreads(
    (input) => [input.threadId],
    ({ threadId, ...input }) =>
      Effect.gen(function* () {
        const { target, actor, beyondThread } = yield* overrideTarget(threadId);
        const record = yield* ThreadRecord.ThreadRecord;
        return yield* record
          .endOverride({ ...input, threadId: target }, actor, beyondThread)
          .pipe(Effect.catchTags({ ThreadRecordError: (error) => Effect.fail(failure(error)) }));
      }),
  ),
  thread_record_preview: McpToolAccess.readsAsCallerOfOthers(() =>
    Effect.gen(function* () {
      const threadId = yield* callerThreadId;
      const record = yield* ThreadRecord.ThreadRecord;
      return yield* record.preview(threadId).pipe(Effect.mapError(failure));
    }),
  ),
});
