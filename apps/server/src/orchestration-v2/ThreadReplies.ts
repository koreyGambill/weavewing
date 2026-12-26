import {
  isReactionOnlyAssistantText,
  numberedTurnOrigins,
  parseAssistantReactions,
} from "@weave/shared/messageReactions";
import { senderParent } from "./senderParent.ts";
import {
  CommandId,
  EnvironmentId,
  OrchestratorMcpFailure,
  OrchestratorMcpThreadSendInput,
  OrchestratorMcpThreadSendResult,
  OrchestratorMcpThreadReadResult,
  OrchestratorMcpThreadWaitResult,
  RuntimeMode,
  ProviderInteractionMode,
  MessageId,
  type OrchestrationV2Notification,
  type OrchestrationV2Run,
  type RunId,
  ThreadId,
  isChildThread,
} from "@weave/contracts";
import { subagentResultForRun } from "@weave/provider-core/server/subagentProjection";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";

import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { forkParked } from "../serverActivation.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

/** How long one wait on the replying thread lasts before it looks again. */
const FOLLOW_WAIT_MS = 10 * 60 * 1_000;
const REPLY_TEXT_LIMIT = 8_000;
const REMOTE_REPLY_PAGE_LIMIT = 10;
const FOLLOW_MAX_BACKOFF = Duration.minutes(5);

/** How a follower retries a failed read or delivery; tests step it by hand. */
export const ReplyRetrySchedule = Context.Reference<Schedule.Schedule<unknown>>(
  "weave/orchestration-v2/ThreadReplies/ReplyRetrySchedule",
  {
    defaultValue: () =>
      Schedule.exponential(Duration.seconds(2)).pipe(
        Schedule.modifyDelay(({ duration }) =>
          Effect.succeed(Duration.min(duration, FOLLOW_MAX_BACKOFF)),
        ),
      ),
  },
);

const RemoteRequest = Schema.Struct({
  environmentId: EnvironmentId,
  limits: Schema.Struct({ runtimeMode: RuntimeMode, interactionMode: ProviderInteractionMode }),
  input: OrchestratorMcpThreadSendInput,
});
type RemoteRequest = typeof RemoteRequest.Type;
const decodeRemoteRequest = Schema.decodeEffect(Schema.fromJsonString(RemoteRequest));
const encodeRemoteRequest = Schema.encodeUnknownEffect(Schema.fromJsonString(RemoteRequest));

export interface ThreadReplyRequest {
  readonly messageId: MessageId;
  readonly senderThreadId: ThreadId;
  readonly targetThreadId: ThreadId;
  readonly remote?: RemoteRequest;
}

/** Request-derived ids keep resumed followers from delivering the same reply twice. */
export class ThreadReplies extends Context.Service<
  ThreadReplies,
  {
    readonly sendRemote: (
      request: RemoteRequest & { readonly senderThreadId: ThreadId },
    ) => Effect.Effect<OrchestratorMcpThreadSendResult, OrchestratorMcpFailure>;
    /** Starts following the reply request committed with its message. */
    readonly followCommitted: (messageId: MessageId) => Effect.Effect<boolean>;
    /** Whether `threadId` still owes `to` a reply; a send from it to `to` then answers, not asks. */
    readonly owes: (input: {
      readonly threadId: ThreadId;
      readonly to: ThreadId;
    }) => Effect.Effect<boolean>;
    /** Follows every undelivered request, including those from before a restart. */
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly linkedReplyAcknowledgements: (
      threadId: ThreadId,
      run: OrchestrationV2Run,
      peerEnvironmentId: EnvironmentId,
    ) => Effect.Effect<ReadonlyArray<MessageId> | undefined, OrchestratorMcpFailure>;
  }
>()("weave/orchestration-v2/ThreadReplies") {}

export const replyMessageId = (requestMessageId: MessageId) =>
  MessageId.make(`message:thread-reply:${requestMessageId}`);

const outcomeOf = (run: OrchestrationV2Run): OrchestrationV2Notification["outcome"] =>
  run.status === "completed" ? "completed" : run.status === "failed" ? "failed" : "cancelled";

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const peers = yield* PeerMcpClient.PeerMcpClient;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const outbox = yield* EffectOutbox.EffectOutboxV2;
  const retry = yield* ReplyRetrySchedule;
  const environmentId = yield* ServerEnvironment.ServerEnvironment.pipe(
    Effect.flatMap((environment) => environment.getEnvironmentId),
  );
  // Followers live as long as this service, so shutting down stops them.
  const followers = yield* Scope.Scope;
  const following = new Set<MessageId>();

  /** The run that took the request, or why there is none to wait for. */
  const locate = Effect.fn("ThreadReplies.locate")(function* (request: ThreadReplyRequest) {
    const target = yield* threads.getThreadRecords(request.targetThreadId, ["messages"], {
      messageIds: [request.messageId],
    });
    if (target.thread.deletedAt !== null) return { gone: "was deleted before it replied" } as const;
    const message = target.messages.find((candidate) => candidate.id === request.messageId);
    if (message === undefined) return { gone: "never received the message" } as const;
    return {
      projectId: target.thread.projectId,
      runId: message.runId,
    } as const;
  });

  const replyText = Effect.fn("ThreadReplies.replyText")(function* (
    threadId: ThreadId,
    run: OrchestrationV2Run,
  ) {
    const records = yield* threads.getThreadRecords(
      threadId,
      ["messages", "turnItems", "providerTurns"],
      {
        messageRoles: ["assistant"],
        messageRunIds: [run.id],
        turnItemRunId: run.id,
        turnItemTypes: ["assistant_message"],
      },
    );
    const text = subagentResultForRun(records, run, { requireReport: false }).text.trim();
    const last =
      records.turnItems.findLast((item) => item.type === "assistant_message" && item.text.trim()) ??
      records.messages.findLast((message) => message.text.trim());
    return {
      text:
        text.length <= REPLY_TEXT_LIMIT
          ? text
          : `${text.slice(0, REPLY_TEXT_LIMIT)}\n\n[Cut off. Read the rest with weave_thread_read.]`,
      /** The turn's closing reactions, even when `text` is an earlier message. */
      reactions: parseAssistantReactions(last !== undefined && "text" in last ? last.text : text)
        .reactions,
    };
  });

  /** Whether the asked thread itself already sent the asker a message that names this one in `replyTo`. */
  const answered = (request: ThreadReplyRequest, messageId: MessageId, answeredIn: EnvironmentId) =>
    sql`
      SELECT 1 FROM orchestration_v2_projection_messages
      WHERE thread_id = ${request.senderThreadId} AND role = 'user'
        AND json_extract(payload_json, '$.origin.replyToMessageId') = ${messageId}
        AND json_extract(payload_json, '$.origin.threadId') = ${request.targetThreadId}
        AND json_extract(payload_json, '$.origin.environmentId') = ${answeredIn}
      LIMIT 1
    `.pipe(Effect.map((rows) => rows.length > 0));

  const numberedInputs = Effect.fn("ThreadReplies.numberedInputs")(function* (
    threadId: ThreadId,
    run: OrchestrationV2Run,
  ) {
    const ids = run.inputMessageIds ?? [run.userMessageId];
    const { messages } = yield* threads.getThreadRecords(threadId, ["messages"], {
      messageIds: ids,
    });
    return numberedTurnOrigins(
      ids.flatMap((id) => messages.find((message) => message.id === id) ?? []),
    );
  });

  const markDelivered = (request: ThreadReplyRequest) =>
    DateTime.now.pipe(
      Effect.flatMap(
        (now) => sql`
          UPDATE thread_reply_requests SET delivered_at = ${DateTime.formatIso(now)}
          WHERE message_id = ${request.messageId}
        `,
      ),
    );

  const deliver = Effect.fn("ThreadReplies.deliver")(function* (
    request: ThreadReplyRequest,
    ended: { readonly run: OrchestrationV2Run } | { readonly gone: string },
  ) {
    const sender = yield* threads.getThreadRecords(request.senderThreadId, []);
    // Nobody is left to tell.
    if (sender.thread.deletedAt !== null || sender.thread.archivedAt !== null) {
      return yield* markDelivered(request);
    }
    if (yield* answered(request, request.messageId, environmentId))
      return yield* markDelivered(request);
    const target = yield* threads.getThreadRecords(request.targetThreadId, []);
    const outcome = "run" in ended ? outcomeOf(ended.run) : "failed";
    let answer = "";
    if ("run" in ended && outcome === "completed") {
      const { text, reactions } = yield* replyText(request.targetThreadId, ended.run);
      const number =
        reactions.size === 0
          ? undefined
          : (yield* numberedInputs(request.targetThreadId, ended.run)).find(
              ({ message }) => message.id === request.messageId,
            )?.index;
      // An acknowledged request closes, so recovery never wakes the sender.
      if (number === undefined ? isReactionOnlyAssistantText(text) : reactions.has(number))
        return yield* markDelivered(request);
      answer = parseAssistantReactions(text).body;
    }
    const status =
      "gone" in ended
        ? ended.gone
        : outcome === "completed"
          ? "finished"
          : outcome === "failed"
            ? "failed"
            : "was stopped";
    const parent = yield* senderParent({
      sender: target.thread,
      environmentId,
      receiver: { environmentId, threadId: request.senderThreadId },
      titleOf: (threadId) =>
        threads
          .getThreadShell(threadId)
          .pipe(
            Effect.map((shell) =>
              shell === null || shell.deletedAt !== null ? null : shell.title,
            ),
          ),
    });
    yield* threads.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`server:thread-reply:${request.messageId}`),
      threadId: request.senderThreadId,
      messageId: replyMessageId(request.messageId),
      origin: {
        kind: "thread",
        event: "reply",
        title: target.thread.title.trim() || "Untitled",
        threadId: request.targetThreadId,
        environmentId,
        ...(isChildThread(
          { environmentId, threadId: request.senderThreadId },
          undefined,
          target.thread,
        )
          ? { relationship: "child" as const }
          : {}),
        ...(parent === undefined ? {} : { parent }),
      },
      text: answer || `${status}.`,
      notification: {
        source: { kind: "thread_reply", threadId: request.targetThreadId },
        outcome,
        summary: `Reply from ${target.thread.title.trim() || "a thread"}`,
      },
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
      createdBy: "agent",
      creationSource: "server",
    });
    yield* markDelivered(request);
  });

  /** A run can fail or stop before its steer settles, which may still move the message on. */
  const awaitSteers = Effect.fn("ThreadReplies.awaitSteers")(function* (
    threadId: ThreadId,
    messageIds: ReadonlyArray<MessageId>,
  ) {
    const steers = yield* sql<{ readonly effect_id: string }>`
      SELECT effect_id FROM orchestration_v2_effect_outbox
      WHERE thread_id = ${threadId} AND effect_type = 'provider-turn.steer'
        AND status IN ('pending', 'running')
        AND json_extract(payload_json, '$.messageId') IN ${sql.in(messageIds)}
    `;
    return yield* Effect.forEach(steers, ({ effect_id }) => outbox.awaitSettled(effect_id), {
      discard: true,
    });
  });

  const linkedReplyAcknowledgements = Effect.fn("ThreadReplies.linkedReplyAcknowledgements")(
    function* (threadId: ThreadId, run: OrchestrationV2Run, peerEnvironmentId: EnvironmentId) {
      const requests = (yield* numberedInputs(threadId, run)).filter(
        ({ message: { origin } }) =>
          origin?.kind === "thread" &&
          origin.environmentId === peerEnvironmentId &&
          origin.reply === "expected",
      );
      if (requests.length === 0) return;
      yield* awaitSteers(
        threadId,
        requests.map(({ message }) => message.id),
      );
      if (run.status !== "completed") return [];
      const { reactions } = yield* replyText(threadId, run);
      return requests.filter(({ index }) => reactions.has(index)).map(({ message }) => message.id);
    },
    Effect.mapError(
      () =>
        new OrchestratorMcpFailure({
          code: "orchestration_error",
          message: "Unable to read the linked reply.",
        }),
    ),
  );

  /** Waits out the run that read the request, not the helpers it leaves running. */
  const follow = Effect.fn("ThreadReplies.follow")(function* (request: ThreadReplyRequest) {
    while (true) {
      const located = yield* locate(request);
      if (located.gone !== undefined) return yield* deliver(request, { gone: located.gone });
      const waited = yield* threads
        .waitForThread({
          projectId: located.projectId,
          threadId: request.targetThreadId,
          ...(located.runId === null ? {} : { runId: located.runId }),
          timeoutMs: FOLLOW_WAIT_MS,
        })
        .pipe(
          Effect.catchTags({
            ThreadManagementThreadNotFoundError: () =>
              Effect.succeed({ gone: "was deleted before it replied" } as const),
          }),
        );
      if ("gone" in waited) return yield* deliver(request, waited);
      if (waited.timedOut) continue;
      // Look again after a while: the thread may be gone, and then nothing settles the steer.
      const steers = yield* awaitSteers(request.targetThreadId, [request.messageId]).pipe(
        Effect.timeoutOption(FOLLOW_WAIT_MS),
      );
      if (Option.isNone(steers)) continue;
      // A queued message promoted to a steer moves to the running turn, a declined one to the next.
      const after = yield* locate(request);
      if (after.gone === undefined && after.runId !== located.runId) continue;
      if (waited.run === null) return yield* deliver(request, { gone: "has no run to reply from" });
      return yield* deliver(request, { run: waited.run });
    }
  });

  const remoteCall = <S extends Schema.Decoder<unknown>>(
    remote: RemoteRequest,
    tool: string,
    args: Record<string, unknown>,
    success: S,
  ) =>
    peers.call({
      environmentId: remote.environmentId,
      limits: remote.limits,
      tool,
      arguments: args,
      success,
    });

  const sendThere = (remote: RemoteRequest) =>
    remoteCall(
      remote,
      "weave_thread_send",
      { ...remote.input, reply: false },
      OrchestratorMcpThreadSendResult,
    );

  const deliverRemote = Effect.fn("ThreadReplies.deliverRemote")(function* (
    request: ThreadReplyRequest,
    remote: RemoteRequest,
    outcome: OrchestrationV2Notification["outcome"],
    title: string,
    answer: string,
    receivedAcknowledgements = false,
  ) {
    const parsed = parseAssistantReactions(answer);
    if (
      outcome === "completed" &&
      (isReactionOnlyAssistantText(answer) ||
        (!receivedAcknowledgements && parsed.reactions.size > 0))
    )
      return yield* markDelivered(request);
    const sender = yield* threads.getThreadRecords(request.senderThreadId, []);
    if (sender.thread.deletedAt !== null || sender.thread.archivedAt !== null)
      return yield* markDelivered(request);
    yield* threads.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`server:thread-reply:${request.messageId}`),
      threadId: request.senderThreadId,
      messageId: replyMessageId(request.messageId),
      origin: {
        kind: "thread",
        event: "reply",
        title,
        threadId: request.targetThreadId,
        environmentId: remote.environmentId,
      },
      text:
        answer.length === 0
          ? `${outcome === "completed" ? "finished" : outcome === "failed" ? "failed" : "was stopped"}.`
          : parsed.body,
      notification: {
        source: {
          kind: "thread_reply",
          threadId: request.targetThreadId,
          environmentId: remote.environmentId,
        },
        outcome,
        summary: `Reply from ${title}`,
      },
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
      createdBy: "agent",
      creationSource: "server",
    });
    yield* markDelivered(request);
  });

  /** Replies from the run, or returns the run its message moved to meanwhile. */
  const followRemoteRun = Effect.fn("ThreadReplies.followRemoteRun")(function* (
    request: ThreadReplyRequest,
    remote: RemoteRequest,
    messageId: MessageId,
    runId: RunId,
  ) {
    let ended;
    do {
      ended = yield* remoteCall(
        remote,
        "weave_thread_wait",
        {
          threadId: request.targetThreadId,
          runId,
          timeoutMs: 50_000,
        },
        OrchestratorMcpThreadWaitResult,
      );
    } while (ended.timedOut);
    if (yield* answered(request, messageId, remote.environmentId)) {
      yield* markDelivered(request);
      return undefined;
    }
    let readBy = runId;
    const newestFirst = ended.acknowledgedReplyMessageIds !== undefined;
    let cursor = newestFirst ? Number.MAX_SAFE_INTEGER : undefined;
    let complete = false;
    let foundRequest = false;
    let answer = "";
    let title = "a thread";
    for (let page = 0; page < REMOTE_REPLY_PAGE_LIMIT; page += 1) {
      const read = yield* remoteCall(
        remote,
        "weave_thread_read",
        {
          threadId: request.targetThreadId,
          view: "messages",
          limit: 100,
          maxCharsPerItem: REPLY_TEXT_LIMIT,
          ...(cursor === undefined
            ? {}
            : newestFirst
              ? { beforePosition: cursor }
              : { afterPosition: cursor }),
        },
        OrchestratorMcpThreadReadResult,
      );
      title = read.thread.title.trim() || "a thread";
      const repliedTo = read.items.find((item) => item.messageId === messageId);
      foundRequest ||= repliedTo !== undefined;
      readBy = repliedTo?.runId ?? readBy;
      if (readBy !== runId) return readBy;
      const candidates = read.items.filter(
        (item) =>
          item.type === "assistant_message" && item.runId === ended.runId && item.text?.trim(),
      );
      const item =
        candidates.findLast((item) => !isReactionOnlyAssistantText(item.text!)) ??
        (answer.length === 0 || isReactionOnlyAssistantText(answer)
          ? candidates.at(-1)
          : undefined);
      if (
        item !== undefined &&
        (!newestFirst || answer.length === 0 || isReactionOnlyAssistantText(answer))
      )
        answer = (item.text ?? "").slice(0, REPLY_TEXT_LIMIT);
      const next = newestFirst ? read.earlierPosition : read.nextPosition;
      if (next === null || (newestFirst ? repliedTo !== undefined : !read.hasMore)) {
        complete = true;
        break;
      }
      if (
        next === undefined ||
        (cursor !== undefined && (newestFirst ? next >= cursor : next <= cursor))
      )
        break;
      cursor = next;
    }
    if (ended.acknowledgedReplyMessageIds?.includes(messageId)) {
      yield* markDelivered(request);
      return;
    }
    if (!complete || (newestFirst && !foundRequest)) {
      yield* deliverRemote(
        request,
        remote,
        "failed",
        title,
        "Unable to confirm the reply within the linked thread's history limit.",
      );
      return;
    }
    const { status } = ended;
    yield* deliverRemote(
      request,
      remote,
      status === "completed" ? "completed" : status === "failed" ? "failed" : "cancelled",
      title,
      status === "completed" ? answer : "",
      newestFirst,
    );
  });

  const followRemote = Effect.fn("ThreadReplies.followRemote")(function* (
    request: ThreadReplyRequest,
    remote: RemoteRequest,
    accepted?: OrchestratorMcpThreadSendResult,
  ) {
    const sent = accepted ?? (yield* sendThere(remote));
    let runId: RunId | undefined = sent.runId;
    while (runId !== undefined)
      runId = yield* followRemoteRun(request, remote, sent.messageId, runId);
  });

  const isFinalRemoteFailure = (error: OrchestratorMcpFailure) =>
    error.code === "capability_denied" ||
    error.code === "thread_not_found" ||
    error.code === "run_not_found" ||
    error.code === "thread_not_sendable" ||
    error.code === "invalid_request" ||
    error.code === "runtime_mode_escalation_denied" ||
    error.code === "interaction_mode_escalation_denied";

  const followOne = (request: ThreadReplyRequest, accepted?: OrchestratorMcpThreadSendResult) =>
    Effect.suspend(() => {
      if (following.has(request.messageId)) return Effect.void;
      following.add(request.messageId);
      return Effect.gen(function* () {
        if (request.remote === undefined) yield* follow(request);
        else {
          const remote = request.remote;
          yield* followRemote(request, remote, accepted).pipe(
            Effect.catchTags({
              OrchestratorMcpFailure: Effect.fn("ThreadReplies.remoteFailure")(function* (
                error: OrchestratorMcpFailure,
              ) {
                if (isFinalRemoteFailure(error))
                  return yield* deliverRemote(
                    request,
                    remote,
                    "failed",
                    "a thread",
                    `Unable to receive its reply: ${error.message}`,
                  );
                return yield* error;
              }),
            }),
          );
        }
      }).pipe(
        Effect.retry(retry),
        Effect.ignoreCause({ log: true }),
        Effect.ensuring(Effect.sync(() => following.delete(request.messageId))),
        Effect.forkIn(followers),
        Effect.asVoid,
      );
    });

  const followCommitted = Effect.fn("ThreadReplies.followCommitted")(function* (
    messageId: MessageId,
    accepted?: OrchestratorMcpThreadSendResult,
  ) {
    const pending = yield* sql<{
      readonly sender_thread_id: string;
      readonly target_thread_id: string;
      readonly delivered_at: string | null;
      readonly remote_request: string | null;
    }>`
        SELECT sender_thread_id, target_thread_id, delivered_at, remote_request FROM thread_reply_requests
        WHERE message_id = ${messageId}
      `.pipe(Effect.orDie);
    const recorded = pending[0];
    if (recorded === undefined) return false;
    if (recorded.delivered_at === null)
      yield* followOne(
        {
          messageId,
          senderThreadId: ThreadId.make(recorded.sender_thread_id),
          targetThreadId: ThreadId.make(recorded.target_thread_id),
          ...(recorded.remote_request === null
            ? {}
            : {
                remote: yield* decodeRemoteRequest(recorded.remote_request).pipe(Effect.orDie),
              }),
        },
        accepted,
      );
    return true;
  });

  const owes: ThreadReplies["Service"]["owes"] = (input) =>
    sql<{ readonly owed: number }>`
      SELECT 1 AS owed FROM thread_reply_requests
      WHERE target_thread_id = ${input.threadId}
        AND sender_thread_id = ${input.to}
        AND remote_request IS NULL
        AND delivered_at IS NULL
      LIMIT 1
    `.pipe(
      Effect.map((rows) => rows.length > 0),
      Effect.orDie,
    );

  const start: ThreadReplies["Service"]["start"] = () =>
    forkParked(
      sql<{
        readonly message_id: string;
        readonly sender_thread_id: string;
        readonly target_thread_id: string;
        readonly remote_request: string | null;
      }>`
        SELECT message_id, sender_thread_id, target_thread_id, remote_request FROM thread_reply_requests
        WHERE delivered_at IS NULL
      `.pipe(
        Effect.flatMap((rows) =>
          Effect.forEach(
            rows,
            (row) =>
              Effect.gen(function* () {
                yield* followOne({
                  messageId: MessageId.make(row.message_id),
                  senderThreadId: ThreadId.make(row.sender_thread_id),
                  targetThreadId: ThreadId.make(row.target_thread_id),
                  ...(row.remote_request === null
                    ? {}
                    : {
                        remote: yield* decodeRemoteRequest(row.remote_request).pipe(Effect.orDie),
                      }),
                });
              }),
            { discard: true },
          ),
        ),
        Effect.ignoreCause({ log: true }),
      ),
    );

  const sendRemote: ThreadReplies["Service"]["sendRemote"] = Effect.fn("ThreadReplies.sendRemote")(
    function* (request) {
      if (request.input.clientRequestId === undefined)
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "A remote reply requires a stable request id.",
        });
      const messageId = MessageId.make(
        `message:remote-thread-reply:${request.input.clientRequestId}`,
      );
      const encoded = yield* encodeRemoteRequest(request).pipe(Effect.orDie);
      const now = yield* DateTime.now;
      yield* sql`
      INSERT INTO thread_reply_requests (message_id, sender_thread_id, target_thread_id, created_at, remote_request)
      VALUES (${messageId}, ${request.senderThreadId}, ${request.input.threadId}, ${DateTime.formatIso(now)}, ${encoded})
      ON CONFLICT DO NOTHING
    `.pipe(Effect.orDie);
      const rows = yield* sql<{
        readonly remote_request: string;
      }>`SELECT remote_request FROM thread_reply_requests WHERE message_id = ${messageId}`.pipe(
        Effect.orDie,
      );
      const remote = yield* decodeRemoteRequest(rows[0]!.remote_request).pipe(Effect.orDie);
      const result = yield* sendThere(remote).pipe(
        Effect.catch((error) =>
          Effect.gen(function* () {
            if (isFinalRemoteFailure(error))
              yield* sql`UPDATE thread_reply_requests SET delivered_at = ${DateTime.formatIso(now)} WHERE message_id = ${messageId}`.pipe(
                Effect.orDie,
              );
            else yield* followCommitted(messageId);
            return yield* error;
          }),
        ),
      );
      yield* followCommitted(messageId, result);
      return { ...result, reply: true };
    },
  );

  return ThreadReplies.of({
    sendRemote,
    followCommitted,
    owes,
    start,
    linkedReplyAcknowledgements,
  });
});

export const layer = Layer.effect(ThreadReplies, make);
