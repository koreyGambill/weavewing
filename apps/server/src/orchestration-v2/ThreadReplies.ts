import {
  everyMessage,
  isReactionOnlyAssistantText,
  numberedTurnOrigins,
  parseAssistantReactions,
  turnInputMessageIds,
} from "@weave/shared/messageReactions";
import { latestExecutedRun } from "@weave/shared/orchestrationV2ThreadError";
import { senderParent } from "./senderParent.ts";
import {
  CommandId,
  EnvironmentId,
  EventId,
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
  TurnItemId,
  isChildThread,
  OrchestrationV2AskThreadsError,
  type OrchestrationV2AskThreadsInput,
  type OrchestrationV2AskThreadsResult,
  type OrchestrationV2AskedThreads,
} from "@weave/contracts";
import { blockQuote, oneLine, quotedText } from "@weave/provider-core/server/quotedText";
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
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import { ActsFor, actingFor, theServer } from "../profiles/callerHome.ts";
import { makeStoreReads, threadHome, threadsElsewhere } from "../profiles/homes.ts";
import { whileUnmoved } from "../profiles/moves.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { forkParked } from "../serverActivation.ts";
import { readContinuedRuns } from "./continuedRuns.ts";
import { DispatchModeLimit } from "./DispatchModeLimit.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import type { WordsOf } from "../profiles/wordsOf.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

/** How long one wait on the replying thread lasts before it looks again. */
const FOLLOW_WAIT_MS = 10 * 60 * 1_000;
const REPLY_TEXT_LIMIT = 8_000;
const REMOTE_REPLY_PAGE_LIMIT = 10;
/** The reply text one collected message holds, shared by the threads in it. */
const COLLECTED_TEXT_LIMIT = 40_000;
/** How much of a thread's title a collected message shows. */
const TITLE_LIMIT = 120;
/** How long the first reply to a question for several threads waits for the others. */
export const COLLECT_MS = 5 * 60 * 1_000;
/** How long an overdue reply still waits, so all that came in while the server was down go together. */
const OVERDUE_MS = 5 * 1_000;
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
    /** Follows every reply the collection still expects, whoever recorded the request. */
    readonly followCollection: (input: {
      readonly collection: string;
      readonly collector: ThreadId;
    }) => Effect.Effect<void>;
    /** Whether `target` still owes `collector` a collected reply to this message. */
    readonly collects: (input: {
      readonly messageId: MessageId;
      readonly collector: ThreadId;
      readonly target: ThreadId;
    }) => Effect.Effect<boolean>;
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

/**
 * One question to several threads: the thread that collects the replies, and a key it uses for no
 * other question. Both parts are encoded, so no two questions share an id or can be misread.
 */
export const collectionId = (collector: ThreadId, key: string) =>
  `${encodeURIComponent(collector)}:${encodeURIComponent(key)}`;

/** The message that asks `target`. It carries its collection, so every stored request names it. */
export const collectedMessageId = (collection: string, target: ThreadId) =>
  MessageId.make(`message:thread-ask:${collection}:${encodeURIComponent(target)}`);

const ASK_NOTICE_PREFIX = "thread-ask:";
const askNoticeId = (collection: string) => TurnItemId.make(`${ASK_NOTICE_PREFIX}${collection}`);

const collectionOf = (messageId: MessageId) =>
  /^message:thread-ask:([^:]+:[^:]+):[^:]+$/.exec(messageId)?.[1];

/** Whether the user put the question themselves, as `askThreads` records in its key. */
const askedByUser = (collection: string) =>
  decodeURIComponent(collection.split(":")[1] ?? "").startsWith("user:");

/** A thread's title for a collected message. Whoever names the thread chooses its words. */
const shownTitle = (title: string | undefined) => {
  const line = Array.from(oneLine(title?.trim() ?? "") || "Untitled");
  return line.length <= TITLE_LIMIT ? line.join("") : `${line.slice(0, TITLE_LIMIT).join("")}…`;
};

type Ended =
  | { readonly run: OrchestrationV2Run }
  | { readonly gone: string; readonly at?: DateTime.Utc | null | undefined };

export const replyMessageId = (requestMessageId: MessageId) =>
  MessageId.make(`message:thread-reply:${requestMessageId}`);

const outcomeOf = (run: OrchestrationV2Run): OrchestrationV2Notification["outcome"] =>
  run.status === "completed" ? "completed" : run.status === "failed" ? "failed" : "cancelled";

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const peers = yield* PeerMcpClient.PeerMcpClient;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const outbox = yield* EffectOutbox.EffectOutboxV2;
  const sink = yield* EventSink.EventSinkV2;
  const retry = yield* ReplyRetrySchedule;
  const environmentId = yield* ServerEnvironment.ServerEnvironment.pipe(
    Effect.flatMap((environment) => environment.getEnvironmentId),
  );
  // Followers live as long as this service, so shutting down stops them.
  const followers = yield* Scope.Scope;
  const following = new Set<MessageId>();
  /** How the turns ended that answer collected requests, until their replies are passed on. */
  const ended = new Map<MessageId, Ended>();
  const collecting = yield* Semaphore.make(1);

  /** The run that took the request, or why there is none to wait for. */
  const locate = Effect.fn("ThreadReplies.locate")(function* (request: ThreadReplyRequest) {
    const target = yield* threads.getThreadRecords(request.targetThreadId, ["messages", "runs"], {
      messageIds: [request.messageId],
      runStatuses: ["queued"],
    });
    if (target.thread.deletedAt !== null)
      return { gone: "was deleted before it replied", at: target.thread.deletedAt } as const;
    const message = target.messages.find((candidate) => candidate.id === request.messageId);
    if (message === undefined)
      return { gone: "never received the message", at: undefined } as const;
    // The user may never look, so an agent is told instead of waiting for them.
    if (
      message.createdBy === "agent" &&
      target.runs.some(
        (run) =>
          run.id === message.runId &&
          run.queueHeld === true &&
          run.heldByRestart === "maybe-received",
      )
    )
      return {
        gone: "may not have received the message, because Weavewing restarted while sending it. It waits in that thread until the user sends or removes it",
        at: undefined,
      } as const;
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
    const earlier = yield* readContinuedRuns(run, (fields, filter) =>
      threads.getThreadRecords(threadId, fields, filter),
    );
    const ids = turnInputMessageIds(run, earlier);
    if (ids === undefined) return undefined;
    const records = yield* threads.getThreadRecords(threadId, ["messages"], {
      messageIds: ids,
    });
    const messages = everyMessage(ids, (id) => records.messages.find((row) => row.id === id));
    if (messages === undefined) return undefined;
    return numberedTurnOrigins(messages);
  });

  /**
   * Whether the two threads belong to different profiles now, as after a move. Nothing the asked
   * thread says, nor its name since, then reaches the one that asked.
   */
  const crossesWall = Effect.fn("ThreadReplies.crossesWall")(function* (
    request: Pick<ThreadReplyRequest, "senderThreadId" | "targetThreadId">,
  ) {
    const home = yield* threadHome(sql, request.senderThreadId);
    return (yield* threadsElsewhere(sql, home, [request.targetThreadId])).size > 0;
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

  /** `id`, or a new one for each time it was refused: a refused command keeps its receipt. */
  const untriedCommandId = Effect.fn("ThreadReplies.untriedCommandId")(function* (id: string) {
    for (let attempt = 1; ; attempt++) {
      const commandId = CommandId.make(attempt === 1 ? id : `${id}:${attempt}`);
      if (!(yield* threads.hasReceipt(commandId)) || (yield* threads.commandAccepted(commandId)))
        return commandId;
    }
  });

  /** Returns `false` once the thread is deleted, or if asked `true` once it is not archived. */
  const awaitDeleted = Effect.fn("ThreadReplies.awaitDeleted")(function* (
    threadId: ThreadId,
    until: "deleted" | "deleted or opened" = "deleted",
  ) {
    while (true) {
      const afterSequence = yield* threads.getThreadEventSequence(threadId);
      const { thread } = yield* threads.getThreadRecords(threadId, []);
      if (thread.deletedAt !== null) return false;
      if (until === "deleted or opened" && thread.archivedAt === null) return true;
      yield* threads.streamStoredEventsFrom({ threadId, afterSequence }).pipe(
        Stream.filter(
          ({ event }) => event.type === "thread.unarchived" || event.type === "thread.deleted",
        ),
        Stream.runHead,
      );
    }
  });

  const sayNoReplyComes = Effect.fn("ThreadReplies.sayNoReplyComes")(function* (
    request: ThreadReplyRequest,
  ) {
    yield* threads.dispatch({
      type: "message.dispatch",
      commandId: yield* untriedCommandId(`server:thread-reply:${request.messageId}`),
      onlyIfOpen: true,
      threadId: request.senderThreadId,
      messageId: replyMessageId(request.messageId),
      origin: { kind: "system", event: "no reply" },
      text: `No reply will come to the message you sent to thread ${request.targetThreadId}. Do not wait or ask again.`,
      notification: {
        source: { kind: "thread_reply", threadId: request.targetThreadId },
        outcome: "failed",
        summary: "No reply will come",
      },
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
      createdBy: "agent",
      creationSource: "server",
      // Our own words, naming only the thread it already wrote to.
      wordsOf: { by: "no reply", threadId: request.senderThreadId },
    });
  });

  const deliverAt = Effect.fn("ThreadReplies.deliver")(function* (
    begunAt: number,
    request: ThreadReplyRequest,
    ended: Ended,
  ) {
    // Nobody is left to tell.
    if (!(yield* awaitDeleted(request.senderThreadId, "deleted or opened")))
      return yield* markDelivered(request);
    if (yield* answered(request, request.messageId, environmentId))
      return yield* markDelivered(request);
    if (yield* crossesWall(request)) {
      yield* sayNoReplyComes(request);
      return yield* markDelivered(request);
    }
    const target = yield* threads.getThreadRecords(request.targetThreadId, []);
    const outcome = "run" in ended ? outcomeOf(ended.run) : "failed";
    let answer = "";
    if ("run" in ended && outcome === "completed") {
      const { text, reactions } = yield* replyText(request.targetThreadId, ended.run);
      const number =
        reactions.size === 0
          ? undefined
          : (yield* numberedInputs(request.targetThreadId, ended.run))?.find(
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
      commandId: yield* untriedCommandId(`server:thread-reply:${request.messageId}`),
      onlyIfOpen: true,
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
      wordsOf: { by: "thread reply", begunAt },
    });
    yield* markDelivered(request);
    // For the thread that asked, so the name of a parent in another profile is not found.
  });
  const deliver = (request: ThreadReplyRequest, ended: Ended) =>
    whileUnmoved(sql)((begunAt) => deliverAt(begunAt, request, ended)).pipe(
      Effect.provideService(ActsFor, { threadId: request.senderThreadId }),
    );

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
      const inputs = yield* numberedInputs(threadId, run);
      if (inputs === undefined) {
        // A gap rules out acknowledgements by number. Pending steers can still move the request.
        yield* awaitSteers(
          threadId,
          run.inputMessageIds?.length ? run.inputMessageIds : [run.userMessageId],
        );
        return;
      }
      const requests = inputs.filter(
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
  const awaitEnd = Effect.fn("ThreadReplies.awaitEnd")(function* (request: ThreadReplyRequest) {
    while (true) {
      const located = yield* locate(request);
      if (located.gone !== undefined) return { gone: located.gone, at: located.at };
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
      const steers = yield* awaitSteers(request.targetThreadId, [request.messageId]).pipe(
        Effect.timeoutOption(FOLLOW_WAIT_MS),
      );
      if (Option.isNone(steers)) continue;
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

  /** Every request of the collection, in the order they were sent. */
  const collectedRequests = (collection: string, collector: ThreadId) =>
    sql<{
      readonly message_id: MessageId;
      readonly target_thread_id: ThreadId;
      readonly delivered_at: string | null;
    }>`
      SELECT message_id, target_thread_id, delivered_at FROM thread_reply_requests
      WHERE sender_thread_id = ${collector} AND remote_request IS NULL ORDER BY rowid
    `.pipe(
      Effect.map((rows) =>
        rows.flatMap((row) =>
          collectionOf(row.message_id) === collection
            ? [
                {
                  messageId: row.message_id,
                  senderThreadId: collector,
                  targetThreadId: row.target_thread_id,
                  delivered: row.delivered_at !== null,
                },
              ]
            : [],
        ),
      ),
    );

  /** One thread's part of a collected message. */
  const collectedReply = Effect.fn("ThreadReplies.collectedReply")(function* (
    request: ThreadReplyRequest,
    end: Ended,
    textLimit: number,
  ) {
    if (yield* crossesWall(request))
      return {
        threadId: request.targetThreadId,
        title: "A thread",
        text: "",
        note: "will not answer.",
      };
    const { thread } = yield* threads.getThreadRecords(request.targetThreadId, []);
    const part = {
      threadId: request.targetThreadId,
      title: shownTitle(thread.title),
      text: "",
    };
    if ("gone" in end) return { ...part, note: `${end.gone}.` };
    const outcome = outcomeOf(end.run);
    if (outcome !== "completed")
      return {
        ...part,
        note: `${outcome === "failed" ? "failed" : "was stopped"} before it answered.`,
      };
    const reply = yield* replyText(request.targetThreadId, end.run);
    const body = parseAssistantReactions(reply.text).body.trim();
    if (body === "")
      return {
        ...part,
        note:
          reply.reactions.size > 0
            ? "acknowledged the message without an answer."
            : "finished without an answer.",
      };
    return body.length <= textLimit
      ? { ...part, text: body }
      : { ...part, text: body.slice(0, textLimit), cut: true };
  });

  /**
   * Shows in the asking thread what the user sent and how each thread stands. It is written before
   * the first send, and every later step updates the same notice. The states are stored on it, so
   * they stay true after a restart or when the user rewinds past the replies.
   */
  const showAsked = Effect.fn("ThreadReplies.showAsked")(
    function* (
      collection: string,
      collector: ThreadId,
      update: {
        /** What is being sent, and to whom. Whoever has no stored request once it is `over` was missed. */
        readonly send?: {
          readonly text: string;
          readonly targets: ReadonlyArray<ThreadId>;
          readonly over: boolean;
        };
        readonly replied?: ReadonlySet<string>;
      },
    ) {
      const id = askNoticeId(collection);
      const { runs, turnItems } = yield* threads.getThreadRecords(
        collector,
        ["runs", "turnItems"],
        { turnItemTypes: ["system_notice"] },
      );
      const item = turnItems.find((candidate) => candidate.id === id);
      const shown = item?.type === "system_notice" ? item.askedThreads : undefined;
      const text = shown?.text ?? update.send?.text;
      if (text === undefined) return;
      const requests = new Map(
        (yield* collectedRequests(collection, collector)).map((request) => [
          request.targetThreadId,
          request,
        ]),
      );
      const earlier = new Map(shown?.threads.map((entry) => [entry.threadId, entry]));
      const targets = update.send?.targets ?? [];
      const stateOf = (
        threadId: ThreadId,
      ): OrchestrationV2AskedThreads["threads"][number]["state"] => {
        const request = requests.get(threadId);
        const before = earlier.get(threadId)?.state;
        if (request === undefined) {
          if (update.send?.over === false && targets.includes(threadId)) return "sending";
          return before === "sending" && update.send?.over !== true ? "sending" : "unsent";
        }
        if (request.delivered || update.replied?.has(threadId)) return "replied";
        const end = ended.get(request.messageId);
        const answered = end !== undefined && "run" in end && outcomeOf(end.run) === "completed";
        return answered || before === "answered" ? "answered" : undefined;
      };
      const all = new Set([...earlier.keys(), ...requests.keys(), ...targets]);
      // The user may ask any thread, but this note is also read by the agent of the asking one.
      const elsewhere = yield* threadsElsewhere(sql, yield* threadHome(sql, collector), [...all]);
      const asked = yield* Effect.forEach(all, (threadId) =>
        threads.getThreadShell(threadId).pipe(
          Effect.map((shell) => {
            const state = stateOf(threadId);
            return {
              threadId,
              title: elsewhere.has(threadId)
                ? "A thread"
                : shell === null
                  ? (earlier.get(threadId)?.title ?? shownTitle(""))
                  : shownTitle(shell.title),
              ...(state === undefined ? {} : { state }),
            };
          }),
        ),
      );
      const titles = (entries: typeof asked) =>
        entries.map(({ title }) => quotedText(title)).join(", ");
      const missed = asked.filter(({ state }) => state === "unsent");
      const reached = asked.filter(({ state }) => state !== "unsent");
      // The chat hides a rewound run with everything in it. An entry without a run stands before
      // the first message, which is only right when no run is left to show.
      const visible = runs.filter((run) => run.status !== "rolled_back");
      const runId =
        item !== undefined && (item.runId === null || visible.some((run) => run.id === item.runId))
          ? item.runId
          : (latestExecutedRun(
              // The replies stand below the question.
              visible.filter(
                (run) =>
                  !requests
                    .values()
                    .some(({ messageId }) => run.userMessageId === replyMessageId(messageId)),
              ),
            )?.id ?? null);
      const now = yield* DateTime.now;
      const sequence = yield* sink.latestSequence({ threadId: collector });
      yield* sink.write({
        events: [
          {
            id: EventId.make(`${id}:${sequence}`),
            type: "turn-item.updated",
            threadId: collector,
            ...(runId === null ? {} : { runId }),
            occurredAt: now,
            payload: {
              id,
              threadId: collector,
              runId,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              // The event sink allocates the real position, after the run's existing items.
              ordinal: 0,
              status: "completed",
              title: "Message to several threads",
              startedAt: item?.startedAt ?? now,
              completedAt: now,
              updatedAt: now,
              type: "system_notice",
              level: "info",
              message: [
                ...(reached.length === 0
                  ? []
                  : [`Sent to ${titles(reached)}. The replies arrive here.`]),
                ...(missed.length === 0 ? [] : [`Not sent to ${titles(missed)}.`]),
              ]
                .join(" ")
                .concat(`\n\n${text}`),
              askedThreads: { ask: collection, text, threads: asked },
            },
          },
        ],
      });
    },
    // A missing notice must not read as a failed send.
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not show a message to several threads in the asking thread", {
        cause,
      }),
    ),
  );

  /** Corrects the notices a stop of the server left in the middle of sending. */
  const finishNotices = sql<{ readonly thread_id: string; readonly turn_item_id: string }>`
    SELECT thread_id, turn_item_id FROM orchestration_v2_projection_turn_items
    WHERE turn_item_id >= ${ASK_NOTICE_PREFIX} AND turn_item_id < ${`${ASK_NOTICE_PREFIX}~`}
      AND instr(payload_json, '"state":"sending"') > 0
  `.pipe(
    Effect.flatMap((rows) =>
      Effect.forEach(
        rows,
        (row) => {
          const collection = row.turn_item_id.slice(ASK_NOTICE_PREFIX.length);
          return showAsked(collection, ThreadId.make(row.thread_id), {
            send: { text: "", targets: [], over: true },
          }).pipe(actingFor({ threadId: ThreadId.make(row.thread_id) }));
        },
        { discard: true },
      ),
    ),
    Effect.ignoreCause({ log: true }),
  );

  /**
   * Passes on the collected replies that are in, `request`'s among them. With `whole`, only when
   * no other is due. The stored requests say which belong together, so it makes no difference
   * whether they were sent at once, by a later try, or before a restart.
   */
  const passOnAt = Effect.fn("ThreadReplies.passOn")(function* (
    begunAt: number,
    request: ThreadReplyRequest,
    whole: boolean,
  ) {
    const collection = collectionOf(request.messageId)!;
    const collector = request.senderThreadId;
    const { thread } = yield* threads.getThreadRecords(collector, []);
    const requests = yield* collectedRequests(collection, collector);
    // A stop between sending the replies and recording it leaves only the message.
    const reported = new Set(
      (yield* sql<{ readonly thread_id: string }>`
        SELECT json_extract(reply.value, '$.threadId') AS thread_id
        FROM orchestration_v2_projection_messages AS message,
          json_each(message.payload_json, '$.notification.source.replies') AS reply
        WHERE message.thread_id = ${collector}
          AND json_extract(message.payload_json, '$.notification.source.ask') = ${collection}
      `).map((row) => row.thread_id),
    );
    // Before the requests are marked, so a stop in between repeats it.
    const showReplied = (replied: ReadonlySet<string>) =>
      askedByUser(collection) ? showAsked(collection, collector, { replied }) : Effect.void;
    if (requests.some((stored) => !stored.delivered && reported.has(stored.targetThreadId)))
      yield* showReplied(reported);
    const due: Array<ThreadReplyRequest> = [];
    for (const { delivered, ...stored } of requests) {
      if (delivered) continue;
      if (thread.deletedAt !== null || reported.has(stored.targetThreadId))
        yield* markDelivered(stored);
      else due.push(stored);
    }
    if (!due.some(({ messageId }) => messageId === request.messageId)) return "done" as const;
    if (thread.archivedAt !== null) return "archived" as const;
    const batch = due.flatMap((stored) => {
      const end = ended.get(stored.messageId);
      return end === undefined ? [] : [{ stored, end }];
    });
    if (whole && batch.length < due.length) return "incomplete" as const;

    const replies = yield* Effect.forEach(batch, ({ stored, end }) =>
      collectedReply(
        stored,
        end,
        Math.min(REPLY_TEXT_LIMIT, Math.floor(COLLECTED_TEXT_LIMIT / batch.length)),
      ),
    );
    const waitingFor = yield* Effect.forEach(
      due.filter(({ messageId }) => !ended.has(messageId)),
      Effect.fnUntraced(function* (stored) {
        const threadId = stored.targetThreadId;
        if (yield* crossesWall(stored)) return { threadId, title: "A thread" };
        const shell = yield* threads.getThreadShell(threadId);
        return { threadId, title: shownTitle(shell?.title) };
      }),
    );
    const summary = `Replies from ${batch.length} of ${requests.length} threads`;
    const first = batch[0]!.stored.messageId;
    yield* threads.dispatch({
      type: "message.dispatch",
      commandId: yield* untriedCommandId(`server:thread-reply:${first}`),
      // Archived since the check above, it is refused here and waits like any other.
      onlyIfOpen: true,
      threadId: collector,
      messageId: replyMessageId(first),
      origin: { kind: "system", event: "collected replies" },
      text: [
        `${summary} to the message ${askedByUser(collection) ? "the user sent them from this thread" : "this thread sent them"}. The quoted lines are theirs, not the user's.`,
        ...replies.map(
          ({ threadId, title, text, ...rest }) =>
            `${quotedText(title)} (thread ${threadId}) ${"note" in rest ? rest.note : `answered:\n${blockQuote(text)}${"cut" in rest ? "\n\n[Cut off. Read the rest with weave_thread_read.]" : ""}`}`,
        ),
        waitingFor.length === 0
          ? "No other reply is due."
          : `Not answered yet: ${waitingFor.map(({ title }) => quotedText(title)).join(", ")}. Weavewing passes on what they answer later; do not wait or ask again.`,
      ].join("\n\n"),
      notification: {
        source: { kind: "thread_replies", ask: collection, replies, waitingFor },
        outcome: "updated",
        summary,
      },
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
      createdBy: "agent",
      creationSource: "server",
      wordsOf: { by: "collected replies", begunAt },
    });
    yield* showReplied(new Set([...reported, ...batch.map(({ stored }) => stored.targetThreadId)]));
    yield* Effect.forEach(batch, ({ stored }) => markDelivered(stored), { discard: true });
    return "done" as const;
  });
  const passOn = (request: ThreadReplyRequest, whole: boolean) =>
    collecting
      .withPermits(1)(whileUnmoved(sql)((begunAt) => passOnAt(begunAt, request, whole)))
      .pipe(actingFor({ threadId: request.senderThreadId }));

  /** Returns once a Stop holds the message back, so nothing reads it unless someone resumes it. */
  const awaitStopped = Effect.fn("ThreadReplies.awaitStopped")(function* (
    request: ThreadReplyRequest,
  ) {
    const threadId = request.targetThreadId;
    while (true) {
      const afterSequence = yield* threads.getThreadEventSequence(threadId);
      const { runs, turnItems } = yield* threads.getThreadRecords(threadId, ["runs", "turnItems"], {
        turnItemTypes: ["run_interrupt_request"],
      });
      const last = latestExecutedRun(runs);
      const held = runs.find(
        (run) =>
          run.userMessageId === request.messageId &&
          run.status === "queued" &&
          run.queueHeld === true,
      );
      // A failure or a restart holds messages too, but lets them go again by itself.
      if (held !== undefined && turnItems.some((item) => item.runId === last?.id))
        return {
          gone: "was stopped before it answered",
          // The Stop can be older than the message.
          at: DateTime.max(held.requestedAt, last?.completedAt ?? held.requestedAt),
        } as const;
      yield* threads
        .streamStoredEventsFrom({ threadId, afterSequence, eventType: "run.updated" })
        .pipe(
          Stream.filter(
            ({ event }) => event.type === "run.updated" && event.payload.queueHeld === true,
          ),
          Stream.runHead,
        );
    }
  });

  /**
   * Follows one of several threads asked the same question. Its reply waits for the others up to
   * `COLLECT_MS` after it was given, so they arrive together and nobody is held up for long.
   */
  const collect = Effect.fn("ThreadReplies.collect")(
    function* (request: ThreadReplyRequest) {
      const deleted = awaitDeleted(request.senderThreadId).pipe(Effect.as(undefined));
      const end: Ended | undefined = yield* Effect.raceAllFirst([
        awaitEnd(request),
        awaitStopped(request),
        deleted,
      ]);
      if (end === undefined) return yield* markDelivered(request);
      ended.set(request.messageId, end);
      const now = yield* DateTime.now;
      const at = ("run" in end ? end.run.completedAt : end.at) ?? now;
      const passedOnAt = DateTime.toEpochMillis(at) + COLLECT_MS;
      let whole = true;
      while (true) {
        const outcome = yield* passOn(request, whole).pipe(Effect.retry(retry));
        if (outcome === "done") return;
        if (outcome === "incomplete" && askedByUser(collectionOf(request.messageId)!))
          yield* collecting.withPermits(1)(
            showAsked(collectionOf(request.messageId)!, request.senderThreadId, {}),
          );
        if (outcome === "archived")
          yield* awaitDeleted(request.senderThreadId, "deleted or opened");
        else {
          const left = passedOnAt - DateTime.toEpochMillis(yield* DateTime.now);
          yield* deleted.pipe(Effect.timeoutOption(Math.max(left, OVERDUE_MS)));
          whole = false;
        }
      }
    },
    (effect, request) =>
      Effect.ensuring(
        effect,
        Effect.sync(() => ended.delete(request.messageId)),
      ),
  );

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
    if (outcome === "completed" && isReactionOnlyAssistantText(answer))
      return yield* markDelivered(request);
    if (!(yield* awaitDeleted(request.senderThreadId, "deleted or opened")))
      return yield* markDelivered(request);
    const parsed = parseAssistantReactions(answer);
    // A linked computer's words count as the first profile's; a failure is told in our own.
    const wordsOf: WordsOf =
      outcome === "failed"
        ? { by: "linked reply", threadId: request.senderThreadId }
        : { by: "linked reply", homeProfileId: undefined };
    yield* threads.dispatch({
      type: "message.dispatch",
      commandId: yield* untriedCommandId(`server:thread-reply:${request.messageId}`),
      onlyIfOpen: true,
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
      wordsOf,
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
        if (request.remote === undefined)
          // The asked thread can move while it is awaited. What the asker hears is written for it.
          yield* (
            collectionOf(request.messageId) === undefined ? follow(request) : collect(request)
          ).pipe(actingFor(theServer("waits for the end of an asked thread")));
        else {
          const remote = request.remote;
          yield* followRemote(request, remote, accepted).pipe(
            Effect.provideService(ActsFor, { threadId: request.senderThreadId }),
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
        // The limit is for what the caller sends. The reply is for the thread that asked, also
        // when its user has raised that thread's modes since.
        Effect.provideService(DispatchModeLimit, undefined),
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

  const collects: ThreadReplies["Service"]["collects"] = ({ messageId, collector, target }) =>
    collectionOf(messageId) === undefined
      ? Effect.succeed(false)
      : sql`
          SELECT 1 FROM thread_reply_requests
          WHERE message_id = ${messageId} AND sender_thread_id = ${collector}
            AND target_thread_id = ${target} AND delivered_at IS NULL LIMIT 1
        `.pipe(
          Effect.map((rows) => rows.length > 0),
          Effect.orDie,
        );

  const followCollection: ThreadReplies["Service"]["followCollection"] = ({
    collection,
    collector,
  }) =>
    collectedRequests(collection, collector).pipe(
      Effect.orDie,
      Effect.flatMap((requests) =>
        Effect.forEach(
          requests,
          ({ delivered, ...request }) => (delivered ? Effect.void : followOne(request)),
          { discard: true },
        ),
      ),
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
        Effect.tap(finishNotices),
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
      const collection = collectionId(input.threadId, `user:${input.requestId}`);
      const ask = Effect.fn("ThreadReplies.askThread")(function* (threadId: ThreadId) {
        const shell = yield* threads.getThreadShell(threadId);
        if (shell === null || shell.deletedAt !== null) return false;
        const messageId = collectedMessageId(collection, threadId);
        yield* threads.sendToThread({
          ...ThreadManagement.clientMessageAuthor({ kind: "user" }, input.creationSource ?? "web"),
          projectId: shell.projectId,
          commandId: yield* untriedCommandId(`command:${messageId}`),
          threadId,
          messageId,
          replyRequested: true,
          replyThreadId: input.threadId,
          text: input.text,
          attachments: [],
          // A thread that waits for the user reads it once they have answered.
          mode: shell.pendingRuntimeRequest == null ? "auto" : "queue",
        });
        return true;
      });
      const targets = [...new Set(input.threadIds)].filter((id) => id !== input.threadId);
      const show = (over: boolean) =>
        collecting.withPermits(1)(
          showAsked(collection, input.threadId, { send: { text: input.text, targets, over } }),
        );
      const sending = Effect.forEach(targets, (threadId) =>
        ask(threadId).pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Could not send a message to one of several threads", {
              threadId,
              cause,
            }).pipe(Effect.as(false)),
          ),
          Effect.map((sent) => ({ threadId, sent })),
          // Whole, so what is stored when the caller goes away is what gets followed.
          Effect.uninterruptible,
        ),
      );
      // Shown first, so a stop of the server in between leaves no reply without its question.
      const results = yield* show(false).pipe(
        Effect.andThen(sending),
        // After the last send, so an early reply still waits for the others.
        Effect.ensuring(
          show(true).pipe(
            Effect.andThen(followCollection({ collection, collector: input.threadId })),
          ),
        ),
      );
      return {
        sentThreadIds: results.flatMap(({ threadId, sent }) => (sent ? [threadId] : [])),
        failedThreadIds: results.flatMap(({ threadId, sent }) => (sent ? [] : [threadId])),
      };
    },
  );

  const store = ThreadReplies.of({
    sendRemote,
    askThreads,
    followCommitted,
    followCollection,
    collects,
    owes,
    start,
    linkedReplyAcknowledgements,
  });
  const failed = () =>
    new OrchestratorMcpFailure({ code: "invalid_request", message: "The thread was not found." });
  return makeStoreReads(sql, failed).declareStore(store, {
    checksItself: {
      "hands nothing over between profiles": ["sendRemote", "followCommitted", "followCollection"],
      "answers yes or no to an id": ["collects"],
    },
    absent: { owes: false },
    forServer: ["askThreads"],
    ofNobody: ["start"],
  });
});

export const layer = Layer.effect(ThreadReplies, make);
