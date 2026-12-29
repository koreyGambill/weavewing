import {
  CommandId,
  MessageId,
  type OrchestratorMcpFailure,
  type ProjectId,
  type ThreadId,
  type ThreadRecordAddRequest,
  type ThreadRecordAppliedEntry,
  type ThreadRecordEntry,
  ThreadRecordError,
  type ThreadRecordImmediateDelivery,
  type ThreadRecordSteerOutcome,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { OVERRIDE_STEER_ORIGIN } from "../orchestration-v2/overrideSteer.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { renderOverrideSteer } from "./renderThreadRecord.ts";
import { ActsFor } from "../profiles/callerHome.ts";
import * as ThreadRecord from "./ThreadRecord.ts";

interface OverrideSteerOptions {
  /** The thread that applied it, which already knows; it is never sent to. */
  readonly skipThreadId?: ThreadId;
  /** The caller's own check for a thread it did not name; a failure skips that thread. */
  readonly admit?: (threadId: ThreadId) => Effect.Effect<void, OrchestratorMcpFailure>;
}

/**
 * Sends an override in force into the running turns of the threads its committed scope reaches,
 * as an advisory steer: it never stops or restarts a turn, or asks for a reply, and a thread whose
 * turn has ended by the time the steer commits is skipped rather than woken. Command ids follow the
 * entry's revision, so a retry sends nothing twice. Next-turn delivery of the record is untouched.
 */
export const steerOverride = Effect.fn("steerOverride")(function* (
  entry: ThreadRecordEntry,
  options: OverrideSteerOptions = {},
) {
  const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
  if (entry.state !== "active" || entry.until === undefined || !(Date.parse(entry.until) > nowMs))
    return { threads: [] } satisfies ThreadRecordImmediateDelivery;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const record = yield* ThreadRecord.ThreadRecord;
  const targets = yield* record.runningThreadsReached(entry);
  const text = renderOverrideSteer(entry);

  const steer = Effect.fn("steerOverride.thread")(function* (target: {
    readonly threadId: ThreadId;
    readonly projectId: ProjectId;
  }) {
    const commandId = CommandId.make(
      `override-steer:${entry.threadId}:${entry.id}:${entry.revision}:${target.threadId}`,
    );
    if (yield* threads.commandAccepted(commandId)) return "steered" as const;
    // A retry or replay holding a revision since changed or ended sends nothing out of date.
    const inForce = (yield* record.overview(target.threadId)).inForce.some(
      (candidate) =>
        candidate.id === entry.id &&
        candidate.threadId === entry.threadId &&
        candidate.revision === entry.revision,
    );
    if (!inForce) return "unavailable" as const;
    if (options.admit !== undefined) {
      const admitted = yield* options.admit(target.threadId).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );
      if (!admitted) return "not_permitted" as const;
    }
    return yield* threads
      .sendToThread({
        origin: OVERRIDE_STEER_ORIGIN,
        projectId: target.projectId,
        commandId,
        threadId: target.threadId,
        messageId: MessageId.make(commandId),
        text,
        attachments: [],
        mode: "steer",
        advisoryOnly: true,
        createdBy: "system",
        creationSource: "server",
      })
      .pipe(
        // It was just read as in force there, so these are that thread's own instructions.
        Effect.provideService(ActsFor, { threadId: target.threadId }),
        Effect.as<ThreadRecordSteerOutcome>("steered"),
        Effect.catchTags({
          OrchestratorAdvisorySkippedError: (error) =>
            Effect.succeed<ThreadRecordSteerOutcome>(
              error.reason === "idle" ? "turn_ended" : "unavailable",
            ),
          ThreadManagementNoSteerableRunError: () =>
            Effect.succeed<ThreadRecordSteerOutcome>("turn_ended"),
          ThreadManagementThreadArchivedError: () =>
            Effect.succeed<ThreadRecordSteerOutcome>("unavailable"),
          ThreadManagementThreadNotFoundError: () =>
            Effect.succeed<ThreadRecordSteerOutcome>("unavailable"),
          OrchestratorThreadAboveModeLimitError: () =>
            Effect.succeed<ThreadRecordSteerOutcome>("not_permitted"),
        }),
      );
  });

  const results = yield* Effect.forEach(
    targets.filter(({ threadId }) => threadId !== options.skipThreadId),
    (target) =>
      steer(target).pipe(
        Effect.catch((error) =>
          Effect.logWarning("Could not send an override into a running turn", {
            threadId: target.threadId,
            entryId: entry.id,
            error,
          }).pipe(Effect.as<ThreadRecordSteerOutcome>("failed")),
        ),
        Effect.map((outcome) => ({ threadId: target.threadId, outcome })),
      ),
    { concurrency: 4 },
  );
  return { threads: results } satisfies ThreadRecordImmediateDelivery;
});

/** A user's addition to the record, in the scope they chose, sent at once when they ask. */
export const addFromUser = Effect.fn("addFromUser")(function* ({
  sendImmediately,
  scope,
  widening,
  ...input
}: ThreadRecordAddRequest) {
  // Only an override, which always ends, is sent at once.
  if (sendImmediately === true && input.entry.until === undefined)
    return yield* new ThreadRecordError({ code: "invalid" });
  const record = yield* ThreadRecord.ThreadRecord;
  const entry = yield* record.add(
    input,
    "user",
    scope === undefined ? undefined : { scope, widening },
  );
  if (sendImmediately !== true) return entry;
  const immediateDelivery = yield* steerOverride(entry);
  return { ...entry, immediateDelivery } satisfies ThreadRecordAppliedEntry;
});
