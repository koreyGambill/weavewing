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
  OrchestrationV2AskThreadsError,
  type OrchestrationV2AskThreadsInput,
  type OrchestrationV2AskThreadsResult,
} from "@weave/contracts";
import { blockQuote, oneLine } from "@weave/provider-core/server/quotedText";
import { subagentResultForRun } from "@weave/provider-core/server/subagentProjection";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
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
/** The reply text one collected message holds, shared by the threads in it. */
const COLLECTED_TEXT_LIMIT = 40_000;
/** How long the first reply to a question for several threads waits for the others. */
export const COLLECT_MS = 5 * 60 * 1_000;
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
    /**
     * Puts the user's message to several threads and collects their replies in `input.threadId`.
     * A thread that cannot take it is named in the result and keeps nobody else from getting it.
     */
    readonly askThreads: (
      input: OrchestrationV2AskThreadsInput,
    ) => Effect.Effect<OrchestrationV2AskThreadsResult, OrchestrationV2AskThreadsError>;
    /** Starts following the reply request committed with its message. */
    readonly followCommitted: (messageId: MessageId) => Effect.Effect<boolean>;
    /** Whether the reply to this message is collected with those of other threads and still due. */
    readonly collects: (messageId: MessageId) => Effect.Effect<boolean>;
    /** Whether `threadId` still owes `to` a reply; a send from it to `to` then answers, not asks. */
    readonly owes: (input: {
      readonly threadId: ThreadId;
      readonly to: ThreadId;
    }) => Effect.Effect<boolean>;
    /** Follows every undelivered request, including those from before a restart. */
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
  }
>()("weave/orchestration-v2/ThreadReplies") {}

/**
 * The message that puts question `ask` to the thread at `index`. The shared start of these ids is
 * what makes them one question, whose replies are collected.
 */
export const askMessageId = (ask: string, index: number) =>
  MessageId.make(`message:thread-ask:${ask}:${index}`);

const askPart = (messageId: MessageId) => {
  const match = /^(message:thread-ask:.+):(\d+)$/s.exec(messageId);
  return match === null ? undefined : { ask: match[1]!, index: Number(match[2]) };
};

type Ended = { readonly run: OrchestrationV2Run } | { readonly gone: string };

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
  /** Single requests by message id, questions to several threads by their shared id. */
  const following = new Set<string>();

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

  /** Whether the thread already sent the asker a message that names this one in `replyTo`. */
  const answered = (senderThreadId: ThreadId, messageId: MessageId) =>
    sql`
      SELECT 1 FROM orchestration_v2_projection_messages
      WHERE thread_id = ${senderThreadId} AND role = 'user'
        AND json_extract(payload_json, '$.origin.replyToMessageId') = ${messageId}
      LIMIT 1
    `.pipe(Effect.map((rows) => rows.length > 0));

  /** The number an agent uses for the request in that run's reactions. */
  const numberIn = Effect.fn("ThreadReplies.numberIn")(function* (
    request: ThreadReplyRequest,
    run: OrchestrationV2Run,
  ) {
    const ids = run.inputMessageIds ?? [run.userMessageId];
    const { messages } = yield* threads.getThreadRecords(request.targetThreadId, ["messages"], {
      messageIds: ids,
    });
    return numberedTurnOrigins(
      ids.flatMap((id) => messages.find((message) => message.id === id) ?? []),
    ).find(({ message }) => message.id === request.messageId)?.index;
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
    ended: Ended,
  ) {
    const sender = yield* threads.getThreadRecords(request.senderThreadId, []);
    // Nobody is left to tell.
    if (sender.thread.deletedAt !== null || sender.thread.archivedAt !== null) {
      return yield* markDelivered(request);
    }
    if (yield* answered(request.senderThreadId, request.messageId))
      return yield* markDelivered(request);
    const target = yield* threads.getThreadRecords(request.targetThreadId, []);
    const outcome = "run" in ended ? outcomeOf(ended.run) : "failed";
    let answer = "";
    if ("run" in ended && outcome === "completed") {
      const { text, reactions } = yield* replyText(request.targetThreadId, ended.run);
      const number = reactions.size === 0 ? undefined : yield* numberIn(request, ended.run);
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
  const awaitSteer = Effect.fn("ThreadReplies.awaitSteer")(function* (request: ThreadReplyRequest) {
    const steers = yield* sql<{ readonly effect_id: string }>`
      SELECT effect_id FROM orchestration_v2_effect_outbox
      WHERE thread_id = ${request.targetThreadId} AND effect_type = 'provider-turn.steer'
        AND status IN ('pending', 'running')
        AND json_extract(payload_json, '$.messageId') = ${request.messageId}
    `;
    return yield* Effect.forEach(steers, ({ effect_id }) => outbox.awaitSettled(effect_id), {
      discard: true,
    }).pipe(Effect.timeoutOption(FOLLOW_WAIT_MS), Effect.map(Option.isSome));
  });

  /** Waits out the run that read the request, not the helpers it leaves running. */
  const awaitEnd = Effect.fn("ThreadReplies.awaitEnd")(function* (request: ThreadReplyRequest) {
    while (true) {
      const located = yield* locate(request);
      if (located.gone !== undefined) return { gone: located.gone };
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
      if ("gone" in waited) return waited;
      if (waited.timedOut) continue;
      // Look again after a while: the thread may be gone, and then nothing settles the steer.
      if (!(yield* awaitSteer(request))) continue;
      // A queued message promoted to a steer moves to the running turn, a declined one to the next.
      const after = yield* locate(request);
      if (after.gone === undefined && after.runId !== located.runId) continue;
      if (waited.run === null) return { gone: "has no run to reply from" };
      return { run: waited.run };
    }
  });

  const follow = Effect.fn("ThreadReplies.follow")(function* (request: ThreadReplyRequest) {
    yield* deliver(request, yield* awaitEnd(request));
  });

  /** One thread's part of a collected message. */
  const collectedReply = Effect.fn("ThreadReplies.collectedReply")(function* (
    request: ThreadReplyRequest,
    ended: Ended,
    textLimit: number,
  ) {
    const { thread } = yield* threads.getThreadRecords(request.targetThreadId, []);
    const title = oneLine(thread.title.trim()) || "Untitled";
    const part = (said: string, text = "") => ({
      threadId: request.targetThreadId,
      title,
      said,
      text,
    });
    if ("gone" in ended) return part(`${ended.gone}.`);
    const outcome = outcomeOf(ended.run);
    if (outcome !== "completed")
      return part(`${outcome === "failed" ? "failed" : "was stopped"} before it answered.`);
    const reply = yield* replyText(request.targetThreadId, ended.run);
    const body = parseAssistantReactions(reply.text).body.trim();
    if (body === "")
      return part(
        reply.reactions.size > 0
          ? "acknowledged the message without an answer."
          : "finished without an answer.",
      );
    return part(
      "answered:",
      body.length <= textLimit
        ? body
        : `${body.slice(0, textLimit)}\n\n[Cut off. Read the rest with weave_thread_read.]`,
    );
  });

  const deliverCollected = Effect.fn("ThreadReplies.deliverCollected")(function* (
    ask: string,
    batch: ReadonlyArray<{ readonly request: ThreadReplyRequest; readonly ended: Ended }>,
    open: ReadonlyArray<ThreadReplyRequest>,
  ) {
    const senderThreadId = batch[0]!.request.senderThreadId;
    const markAll = Effect.forEach(batch, ({ request }) => markDelivered(request), {
      discard: true,
    });
    const sender = yield* threads.getThreadRecords(senderThreadId, []);
    if (sender.thread.deletedAt !== null || sender.thread.archivedAt !== null)
      return yield* markAll;
    const [asked] = yield* sql<{ readonly count: number }>`
      SELECT COUNT(*) AS count FROM thread_reply_requests
      WHERE substr(message_id, 1, ${ask.length + 1}) = ${`${ask}:`}
    `;
    const total = asked?.count ?? batch.length;
    const parts = yield* Effect.forEach(batch, ({ request, ended }) =>
      collectedReply(
        request,
        ended,
        Math.min(REPLY_TEXT_LIMIT, Math.floor(COLLECTED_TEXT_LIMIT / batch.length)),
      ),
    );
    const waiting = yield* Effect.forEach(open, ({ targetThreadId }) =>
      threads
        .getThreadShell(targetThreadId)
        .pipe(Effect.map((shell) => oneLine(shell?.title.trim() ?? "") || "Untitled")),
    );
    const indexes = batch.map(({ request }) => askPart(request.messageId)!.index);
    const summary = `Replies from ${batch.length} of ${total} threads`;
    yield* threads.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`server:thread-reply:${ask}:${indexes.join(".")}`),
      threadId: senderThreadId,
      messageId: MessageId.make(`message:thread-reply:${ask}:${indexes.join(".")}`),
      origin: { kind: "system", event: "collected replies" },
      text: [
        `${summary} to the message this thread sent them. The quoted lines are theirs, not the user's.`,
        ...parts.map(
          ({ threadId, title, said, text }) =>
            `${title} (thread ${threadId}) ${said}${text === "" ? "" : `\n${blockQuote(text)}`}`,
        ),
        waiting.length === 0
          ? "No other reply is due."
          : `Not answered yet: ${waiting.join(", ")}. Weavewing passes on what they answer later; do not wait or ask again.`,
      ].join("\n\n"),
      notification: {
        source: { kind: "system" },
        outcome: "updated",
        summary,
        // The timeline shows a notification's summary; the replies open from there.
        detail: [
          ...parts.map(
            ({ title, said, text }) => `${title} ${said}${text === "" ? "" : `\n${text}`}`,
          ),
          ...(waiting.length === 0 ? [] : [`Not answered yet: ${waiting.join(", ")}.`]),
        ].join("\n\n"),
      },
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
      createdBy: "agent",
      creationSource: "server",
    });
    yield* markAll;
  });

  /**
   * Follows every thread asked the same question. Replies wait for each other for `COLLECT_MS`, so
   * they reach the sender together and a thread that never answers holds nobody up.
   */
  const followAsk = Effect.fn("ThreadReplies.followAsk")(function* (ask: string) {
    const due = yield* sql<{
      readonly message_id: MessageId;
      readonly sender_thread_id: ThreadId;
      readonly target_thread_id: ThreadId;
    }>`
      SELECT message_id, sender_thread_id, target_thread_id FROM thread_reply_requests
      WHERE substr(message_id, 1, ${ask.length + 1}) = ${`${ask}:`} AND delivered_at IS NULL
    `;
    if (due.length === 0) return;
    // A stop between sending a collected message and recording it leaves only the message.
    const prefix = `message:thread-reply:${ask}:`;
    const sent = yield* sql<{ readonly message_id: string }>`
      SELECT message_id FROM orchestration_v2_projection_messages
      WHERE thread_id = ${due[0]!.sender_thread_id}
        AND substr(message_id, 1, ${prefix.length}) = ${prefix}
    `;
    const reported = new Set(
      sent.flatMap(({ message_id }) => message_id.slice(prefix.length).split(".").map(Number)),
    );
    const open = new Map<MessageId, ThreadReplyRequest>();
    for (const row of due) {
      const request = {
        messageId: row.message_id,
        senderThreadId: row.sender_thread_id,
        targetThreadId: row.target_thread_id,
      };
      if (reported.has(askPart(row.message_id)!.index)) yield* markDelivered(request);
      else open.set(row.message_id, request);
    }
    const ends = yield* Queue.unbounded<{
      readonly request: ThreadReplyRequest;
      readonly ended: Ended;
    }>();
    for (const request of open.values())
      yield* awaitEnd(request).pipe(
        Effect.retry(retry),
        Effect.flatMap((ended) => Queue.offer(ends, { request, ended })),
        Effect.forkScoped,
      );
    while (open.size > 0) {
      const first = yield* Queue.take(ends);
      open.delete(first.request.messageId);
      const batch = [first];
      yield* Effect.gen(function* () {
        while (open.size > 0) {
          const next = yield* Queue.take(ends);
          open.delete(next.request.messageId);
          batch.push(next);
        }
      }).pipe(Effect.timeoutOption(COLLECT_MS));
      yield* deliverCollected(ask, batch, [...open.values()]).pipe(Effect.retry(retry));
    }
  }, Effect.scoped);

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
  ) {
    const parsed = parseAssistantReactions(answer);
    if (outcome === "completed" && isReactionOnlyAssistantText(answer))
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
    if (yield* answered(request.senderThreadId, messageId)) {
      yield* markDelivered(request);
      return undefined;
    }
    let readBy = runId;
    let afterPosition: number | undefined;
    let answer = "";
    let title = "a thread";
    while (true) {
      const read = yield* remoteCall(
        remote,
        "weave_thread_read",
        {
          threadId: request.targetThreadId,
          view: "messages",
          limit: 100,
          maxCharsPerItem: REPLY_TEXT_LIMIT,
          ...(afterPosition === undefined ? {} : { afterPosition }),
        },
        OrchestratorMcpThreadReadResult,
      );
      title = read.thread.title.trim() || "a thread";
      readBy = read.items.find((item) => item.messageId === messageId)?.runId ?? readBy;
      const candidates = read.items.filter(
        (item) =>
          item.type === "assistant_message" && item.runId === ended.runId && item.text?.trim(),
      );
      const item =
        candidates.findLast((item) => !isReactionOnlyAssistantText(item.text!)) ??
        (answer.length === 0 || isReactionOnlyAssistantText(answer)
          ? candidates.at(-1)
          : undefined);
      if (item !== undefined) answer = (item.text ?? "").slice(0, REPLY_TEXT_LIMIT);
      if (!read.hasMore || read.nextPosition === null) break;
      afterPosition = read.nextPosition;
    }
    if (readBy !== runId) return readBy;
    const { status } = ended;
    yield* deliverRemote(
      request,
      remote,
      status === "completed" ? "completed" : status === "failed" ? "failed" : "cancelled",
      title,
      status === "completed" ? answer : "",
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
      const ask = request.remote === undefined ? askPart(request.messageId)?.ask : undefined;
      const key = ask ?? request.messageId;
      if (following.has(key)) return Effect.void;
      following.add(key);
      return Effect.gen(function* () {
        if (ask !== undefined) yield* followAsk(ask);
        else if (request.remote === undefined) yield* follow(request);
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
        Effect.ensuring(Effect.sync(() => following.delete(key))),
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

  const collects: ThreadReplies["Service"]["collects"] = (messageId) =>
    askPart(messageId) === undefined
      ? Effect.succeed(false)
      : sql`
          SELECT 1 FROM thread_reply_requests
          WHERE message_id = ${messageId} AND delivered_at IS NULL LIMIT 1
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

  const askThreads: ThreadReplies["Service"]["askThreads"] = Effect.fn("ThreadReplies.askThreads")(
    function* (input) {
      const collector = yield* threads
        .getThreadShell(input.threadId)
        .pipe(Effect.mapError((cause) => new OrchestrationV2AskThreadsError({ cause })));
      if (collector === null || collector.deletedAt !== null || collector.archivedAt !== null)
        return yield* new OrchestrationV2AskThreadsError({ reason: "collector_closed" });
      const targets = [...new Set(input.threadIds)].filter((id) => id !== input.threadId);
      const results = yield* Effect.forEach(targets, (threadId, index) =>
        Effect.gen(function* () {
          const shell = yield* threads.getThreadShell(threadId);
          if (shell === null || shell.deletedAt !== null) return { threadId, sent: false } as const;
          const messageId = askMessageId(input.requestId, index);
          yield* threads.sendToThread({
            origin: { kind: "user" },
            projectId: shell.projectId,
            commandId: CommandId.make(`command:${messageId}`),
            threadId,
            messageId,
            replyRequested: true,
            replyThreadId: input.threadId,
            text: input.text,
            attachments: [],
            mode: "auto",
            createdBy: "user",
            creationSource: "web",
          });
          return { threadId, sent: true } as const;
        }).pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Could not send a message to one of several threads", {
              threadId,
              cause,
            }).pipe(Effect.as({ threadId, sent: false } as const)),
          ),
        ),
      );
      const first = results.findIndex(({ sent }) => sent);
      // Follows once every message is out, so an early reply still waits for the others.
      if (first !== -1) yield* followCommitted(askMessageId(input.requestId, first));
      return {
        sentThreadIds: results.flatMap(({ threadId, sent }) => (sent ? [threadId] : [])),
        failedThreadIds: results.flatMap(({ threadId, sent }) => (sent ? [] : [threadId])),
      };
    },
  );

  return ThreadReplies.of({ sendRemote, askThreads, followCommitted, collects, owes, start });
});

export const layer = Layer.effect(ThreadReplies, make);
