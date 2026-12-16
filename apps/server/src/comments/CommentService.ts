import {
  CommandId,
  MessageId,
  ThreadId,
  commentNumber,
  type Comment,
  type CommentEntry,
  type CommentId,
  type ModelSelection,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type ProviderInstanceId,
  type ThreadComments,
} from "@weave/contracts";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Deferred from "effect/Deferred";
import * as Clock from "effect/Clock";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import { COMMENT_QUICK_MODEL, latestAskedOrdinal } from "./commentDecisions.ts";
import {
  commentPassage,
  latestCommentChange,
  renderAnswererPrimer,
  renderCheckTurn,
  renderConversationForAnswerer,
  renderQuickAnswerPrompt,
} from "./commentPrompts.ts";

/** Checks one thread runs at once; the rest wait in comment order. */
const CHECKS_PER_THREAD = 2;
/** Checks one thread starts per UTC day before checks switch to on request. */
const DAILY_CHECKS_PER_THREAD = 40;
/** A session answers this many comments, then a fresh one replaces it. */
const ANSWERS_PER_SESSION = 10;
/** The conversation a session reads, about 60,000 tokens. */
const CONVERSATION_MAX_CHARS = 240_000;
/** A session catches up on newer messages in its next turn until they pass this size. */
const CONVERSATION_DELTA_MAX_CHARS = 40_000;
const STREAM_WRITE_INTERVAL_MS = 150;
const QUICK_ANSWER_TIMEOUT = Duration.seconds(45);
const PRIMER_TIMEOUT = Duration.seconds(90);

export class CommentServiceError extends Schema.TaggedError<CommentServiceError>()(
  "CommentServiceError",
  { reason: Schema.String },
) {
  override get message(): string {
    return this.reason;
  }
}

export interface CommentReadResult {
  readonly comment: Comment;
  readonly entries: ReadonlyArray<CommentEntry>;
}

export class CommentService extends Context.Service<
  CommentService,
  {
    /** Streams the quick answer to a question or reply into its reserved answer entry. */
    readonly answerQuickly: (input: {
      readonly threadId: ThreadId;
      readonly commentId: CommentId;
      readonly ordinal: number;
    }) => Effect.Effect<void>;
    /** Starts queued checks of a thread, up to its limit. */
    readonly startChecks: (input: { readonly threadId: ThreadId }) => Effect.Effect<void>;
    /** Gets a session ready for the thread's next comment, so its first answer is warm. */
    readonly warm: (input: { readonly threadId: ThreadId }) => Effect.Effect<void>;
    /** Records a check's verdict; only the comment's own check fork may call it. */
    readonly recordVerdict: (input: {
      readonly callerThreadId: ThreadId;
      readonly commentId: CommentId;
      readonly verdict: "confirmed" | "revised" | "unsure";
      readonly answer?: string | undefined;
      readonly note?: string | undefined;
    }) => Effect.Effect<
      { readonly commentId: CommentId; readonly state: string },
      CommentServiceError
    >;
    /** Comments the calling thread may read: its own, or its owner's for a check fork. */
    readonly read: (input: {
      readonly callerThreadId: ThreadId;
      readonly ids?: ReadonlyArray<CommentId> | undefined;
      readonly open?: boolean | undefined;
    }) => Effect.Effect<ReadonlyArray<CommentReadResult>, CommentServiceError>;
    /** Follows check forks to their end and recovers checks a restart cut off. */
    readonly start: () => Effect.Effect<void>;
  }
>()("weave/comments/CommentService") {}

interface AnswerSession {
  readonly threadId: ThreadId;
  readonly ownerThreadId: ThreadId;
  /** Owner messages the session has read, by id. */
  readonly seenMessages: Set<string>;
  /** Comment entries the session has read, as `C3:2`. */
  readonly seenEntries: Set<string>;
  answers: number;
  busy: boolean;
  primed: boolean;
  lastUsedAt: number;
  failed: boolean;
}

const entryKey = (entry: Pick<CommentEntry, "commentId" | "ordinal">) =>
  `${entry.commentId}:${entry.ordinal}`;

const isTerminalRunStatus = (status: string) =>
  status === "completed" ||
  status === "failed" ||
  status === "cancelled" ||
  status === "interrupted" ||
  status === "rolled_back";

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const providers = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const random = yield* SecureRandom.SecureRandom;
  const sql = yield* SqlClient.SqlClient;

  // Warm-ups outlive the answer that triggers them, so they run in the service's own scope.
  const serviceScope = yield* Effect.scope;
  const forkInService = <A, E>(effect: Effect.Effect<A, E>) =>
    forkParked(effect).pipe(Scope.provide(serviceScope));
  const sessions = yield* Ref.make<ReadonlyArray<AnswerSession>>([]);
  const poolLock = yield* Semaphore.make(1);
  // Completed whenever a session frees up, then replaced, so a full pool can wait for one.
  const sessionFreed = yield* Ref.make(yield* Deferred.make<void>());
  const signalSessionFreed = Effect.gen(function* () {
    const next = yield* Deferred.make<void>();
    const previous = yield* Ref.getAndSet(sessionFreed, next);
    yield* Deferred.succeed(previous, undefined);
  });
  const checksLock = yield* Semaphore.make(1);

  const newId = (prefix: string) => random.uuidV4().pipe(Effect.map((uuid) => `${prefix}:${uuid}`));

  const commentsOf = (threadId: ThreadId) =>
    projections
      .getThreadComments(threadId)
      .pipe(Effect.catchCause(() => Effect.succeed<ThreadComments>({ comments: [], entries: [] })));

  const answererInstance = Effect.gen(function* () {
    const instances = yield* providers.listInstances;
    return (
      instances.find((instance) => instance.enabled && instance.driverKind === "claudeAgent")
        ?.instanceId ?? null
    );
  });

  const answererSelection = (instanceId: ProviderInstanceId): ModelSelection => ({
    instanceId,
    model: COMMENT_QUICK_MODEL,
    options: [{ id: "effort", value: "low" }],
  });

  const conversationOf = Effect.fn("CommentService.conversationOf")(function* (
    ownerThreadId: ThreadId,
  ) {
    const { thread, messages } = yield* threads.getThreadRecords(ownerThreadId, ["messages"]);
    const conversation = messages.filter(
      (message): message is typeof message & { readonly role: "user" | "assistant" } =>
        (message.role === "user" || message.role === "assistant") &&
        !message.streaming &&
        message.text.trim().length > 0,
    );
    return { thread, conversation };
  });

  const dispatchQuiet = (command: Parameters<typeof orchestrator.dispatch>[0]) =>
    orchestrator.dispatch(command).pipe(
      Effect.asVoid,
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning("comment command failed", { commandType: command.type, cause }),
      ),
    );

  const retireSession = Effect.fn("CommentService.retireSession")(function* (
    session: AnswerSession,
  ) {
    yield* Ref.update(sessions, (all) => all.filter((candidate) => candidate !== session));
    yield* dispatchQuiet({
      type: "thread.delete",
      commandId: CommandId.make(yield* newId(`server:comment-answerer-retire:${session.threadId}`)),
      threadId: session.threadId,
    });
  });

  // Runs one turn in a session and reports the assistant text as it streams.
  const runTurn = Effect.fn("CommentService.runTurn")(function* (input: {
    readonly session: AnswerSession;
    readonly owner: OrchestrationV2AppThread;
    readonly instanceId: ProviderInstanceId;
    readonly text: string;
    readonly timeout: Duration.Input;
    readonly onText: (text: string) => Effect.Effect<void>;
  }) {
    const afterSequence = yield* orchestrator.getThreadEventSequence(input.session.threadId);
    const messageId = MessageId.make(
      yield* newId(`message:comment-answer:${input.session.threadId}`),
    );
    const sent = yield* threads.sendToThread({
      origin: { kind: "user" },
      projectId: input.owner.projectId,
      commandId: CommandId.make(yield* newId(`server:comment-answer:${input.session.threadId}`)),
      threadId: input.session.threadId,
      messageId,
      text: input.text,
      attachments: [],
      modelSelection: answererSelection(input.instanceId),
      mode: "queue",
      createdBy: "system",
      creationSource: "server",
    });
    const runId = sent.run.id;
    let text = "";
    let status = "running";
    yield* orchestrator
      .streamStoredEventsFrom({ threadId: input.session.threadId, afterSequence })
      .pipe(
        Stream.map((stored) => stored.event),
        Stream.takeUntil(
          (event) =>
            event.type === "run.updated" &&
            event.payload.id === runId &&
            isTerminalRunStatus(event.payload.status),
        ),
        Stream.runForEach((event: OrchestrationV2DomainEvent) => {
          if (event.type === "run.updated" && event.payload.id === runId) {
            status = event.payload.status;
            return Effect.void;
          }
          if (
            event.type !== "message.updated" ||
            event.payload.role !== "assistant" ||
            event.payload.runId !== runId ||
            event.payload.text.length <= text.length
          )
            return Effect.void;
          text = event.payload.text;
          return input.onText(text);
        }),
        Effect.timeoutOrElse({
          duration: input.timeout,
          orElse: () => Effect.sync(() => (status = "timed_out")),
        }),
      );
    return { text, completed: status === "completed" };
  });

  const createSession = Effect.fn("CommentService.createSession")(function* (
    owner: OrchestrationV2AppThread,
    instanceId: ProviderInstanceId,
  ) {
    const threadId = ThreadId.make(yield* newId("comment-answerer"));
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(yield* newId(`server:comment-answerer:${owner.id}`)),
      threadId,
      projectId: owner.projectId,
      title: `Comment answers for ${owner.title}`,
      modelSelection: answererSelection(instanceId),
      runtimeMode: "approval-required",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      commentAnswerer: true,
      createdBy: "system",
      creationSource: "server",
    });
    const session: AnswerSession = {
      threadId,
      ownerThreadId: owner.id,
      seenMessages: new Set(),
      seenEntries: new Set(),
      answers: 0,
      busy: true,
      primed: false,
      lastUsedAt: yield* Clock.currentTimeMillis,
      failed: false,
    };
    yield* Ref.update(sessions, (all) => [...all, session]);
    return session;
  });

  /**
   * Takes an idle session of the owner, or starts one. At the pool's size, the least recently
   * used idle session of another thread makes room; when every session is busy, this waits.
   */
  const acquire = Effect.fn("CommentService.acquire")(function* (
    owner: OrchestrationV2AppThread,
    instanceId: ProviderInstanceId,
  ) {
    for (;;) {
      const settings = yield* serverSettings.getSettings.pipe(Effect.orDie);
      const freed = yield* Ref.get(sessionFreed);
      const decision = yield* poolLock.withPermits(1)(
        Effect.gen(function* () {
          const all = yield* Ref.get(sessions);
          const idle = all.find(
            (session) => session.ownerThreadId === owner.id && !session.busy && !session.failed,
          );
          if (idle !== undefined) {
            idle.busy = true;
            return { session: idle, evict: null };
          }
          const live = all.filter((session) => !session.failed);
          if (live.length < settings.commentAnswerPoolSize) return { session: null, evict: null };
          const evict = live
            .filter((session) => !session.busy)
            .sort((left, right) => left.lastUsedAt - right.lastUsedAt)[0];
          if (evict === undefined) return null;
          yield* Ref.update(sessions, (current) => current.filter((session) => session !== evict));
          return { session: null, evict };
        }),
      );
      if (decision === null) {
        yield* Deferred.await(freed);
        continue;
      }
      if (decision.evict !== null) yield* retireSession(decision.evict);
      return decision.session ?? (yield* createSession(owner, instanceId));
    }
  });

  const release = Effect.fn("CommentService.release")(function* (session: AnswerSession) {
    session.busy = false;
    session.lastUsedAt = yield* Clock.currentTimeMillis;
    if (session.failed || session.answers >= ANSWERS_PER_SESSION) {
      yield* retireSession(session);
      // Start the replacement now so the next comment finds it warm.
      if (!session.failed)
        yield* Effect.forkIn(warmNow({ threadId: session.ownerThreadId }), serviceScope);
    }
    yield* signalSessionFreed;
  });

  // The conversation the session has not read yet, or null when it has read everything.
  const conversationUpdate = (
    session: AnswerSession,
    owner: OrchestrationV2AppThread,
    conversation: ReadonlyArray<{
      readonly id: string;
      readonly role: "user" | "assistant";
      readonly text: string;
    }>,
  ) => {
    const unseen = conversation.filter((message) => !session.seenMessages.has(message.id));
    if (unseen.length === 0) return null;
    const rendered = renderConversationForAnswerer({
      title: owner.title,
      messages: session.primed ? unseen : conversation,
      maxChars: CONVERSATION_MAX_CHARS,
    });
    return session.primed ? `The conversation continued:\n\n${rendered}` : rendered;
  };

  // Annotated because release and warmNow refer to each other.
  const warmNow: (input: { readonly threadId: ThreadId }) => Effect.Effect<void> = Effect.fn(
    "CommentService.warmNow",
  )(
    function* (input: { readonly threadId: ThreadId }) {
      const instanceId = yield* answererInstance;
      if (instanceId === null) return;
      const { thread: owner, conversation } = yield* conversationOf(input.threadId);
      const existing = (yield* Ref.get(sessions)).some(
        (session) => session.ownerThreadId === owner.id && !session.failed,
      );
      if (existing) return;
      const session = yield* acquire(owner, instanceId);
      yield* Effect.gen(function* () {
        const update = conversationUpdate(session, owner, conversation);
        if (update === null) return;
        const turn = yield* runTurn({
          session,
          owner,
          instanceId,
          text: renderAnswererPrimer(update),
          timeout: PRIMER_TIMEOUT,
          onText: () => Effect.void,
        });
        if (!turn.completed) {
          session.failed = true;
          return;
        }
        session.primed = true;
        for (const message of conversation) session.seenMessages.add(message.id);
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.sync(() => {
            session.failed = true;
          }).pipe(Effect.andThen(Effect.logWarning("comment session warm-up failed", { cause }))),
        ),
        Effect.ensuring(release(session)),
      );
    },
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning("comment session warm-up failed", { cause }),
    ),
  );

  // Per streamed chunk; the answer's own span covers it.
  // Returns at once; the session warms in the background.
  const warm: CommentService["Service"]["warm"] = (input) =>
    Effect.forkIn(warmNow(input), serviceScope).pipe(Effect.asVoid);

  const writeAnswer = Effect.fnUntraced(function* (entry: CommentEntry) {
    yield* dispatchQuiet({
      type: "comment.entry.write",
      commandId: CommandId.make(
        yield* newId(`server:comment-entry:${entry.threadId}:${entry.commentId}`),
      ),
      threadId: entry.threadId,
      entry,
    });
  });

  const answerQuickly: CommentService["Service"]["answerQuickly"] = Effect.fn(
    "CommentService.answerQuickly",
  )(
    function* (input) {
      const state = yield* commentsOf(input.threadId);
      const comment = state.comments.find((candidate) => candidate.id === input.commentId);
      const entries = state.entries.filter((entry) => entry.commentId === input.commentId);
      const asked = entries.find((entry) => entry.ordinal === input.ordinal);
      const reserved = entries.find(
        (entry) =>
          entry.kind === "answer" &&
          entry.author.kind === "quick" &&
          entry.answers === input.ordinal,
      );
      if (comment === undefined || asked === undefined || reserved === undefined) return;
      if (reserved.status === "complete") return;
      const requestedAt = reserved.timing?.requestedAt ?? DateTime.formatIso(yield* DateTime.now);
      const fail = Effect.fn("CommentService.failQuickAnswer")(function* (text: string) {
        const now = DateTime.formatIso(yield* DateTime.now);
        yield* writeAnswer({
          ...reserved,
          status: "failed",
          text,
          timing: { requestedAt, firstTokenAt: null, completedAt: now },
        });
      });
      const instanceId = yield* answererInstance;
      if (instanceId === null) return yield* fail("Quick answers need a Claude provider.");

      const { thread: owner, conversation } = yield* conversationOf(input.threadId);
      const message = conversation.find((candidate) => candidate.id === comment.anchor.messageId);
      const passage = commentPassage(comment.anchor, message?.text ?? null);
      const session = yield* acquire(owner, instanceId);
      yield* Effect.gen(function* () {
        const earlier = state.comments
          .filter((other) => other.id !== comment.id)
          .map((other) => ({
            comment: other,
            entries: state.entries.filter(
              (entry) =>
                entry.commentId === other.id &&
                entry.status === "complete" &&
                !session.seenEntries.has(entryKey(entry)),
            ),
          }))
          .filter(({ entries: unseen }) => unseen.length > 0);
        const update = conversationUpdate(session, owner, conversation);
        // A long catch-up costs more than a fresh session reading everything at once.
        if (session.primed && update !== null && update.length > CONVERSATION_DELTA_MAX_CHARS) {
          session.answers = ANSWERS_PER_SESSION;
        }
        let firstTokenAt: string | null = null;
        let lastWriteAt = 0;
        const turn = yield* runTurn({
          session,
          owner,
          instanceId,
          text: renderQuickAnswerPrompt({
            conversation: update,
            earlier,
            comment,
            entries,
            asked,
            passage,
          }),
          timeout: QUICK_ANSWER_TIMEOUT,
          // Per streamed chunk; the answer's own span covers it.
          onText: Effect.fnUntraced(function* (text: string) {
            const now = yield* DateTime.now;
            firstTokenAt ??= DateTime.formatIso(now);
            const nowMs = DateTime.toEpochMillis(now);
            if (nowMs - lastWriteAt < STREAM_WRITE_INTERVAL_MS) return;
            lastWriteAt = nowMs;
            yield* writeAnswer({
              ...reserved,
              status: "streaming",
              text,
              timing: { requestedAt, firstTokenAt, completedAt: null },
            });
          }),
        });
        const completedAt = DateTime.formatIso(yield* DateTime.now);
        if (!turn.completed || turn.text.trim().length === 0) {
          session.failed = true;
          return yield* fail(turn.text.trim().length === 0 ? "" : turn.text);
        }
        yield* writeAnswer({
          ...reserved,
          status: "complete",
          text: turn.text.trim(),
          timing: { requestedAt, firstTokenAt, completedAt },
        });
        session.primed = true;
        session.answers += 1;
        for (const message of conversation) session.seenMessages.add(message.id);
        for (const entry of state.entries) session.seenEntries.add(entryKey(entry));
        session.seenEntries.add(entryKey(reserved));
      }).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.sync(() => {
                session.failed = true;
              }).pipe(
                Effect.andThen(Effect.logWarning("comment quick answer failed", { cause })),
                Effect.andThen(fail("")),
              ),
        ),
        Effect.ensuring(release(session)),
      );
    },
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning("comment quick answer failed", { cause }),
    ),
  );

  // Counts every check turn started today, requested ones included. A count it cannot read is
  // treated as over the cap, so a broken query never lets checks run unbounded.
  const checksStartedToday = Effect.fn("CommentService.checksStartedToday")(
    function* (ownerThreadId: ThreadId) {
      const day = DateTime.formatIsoDateUtc(yield* DateTime.now);
      const rows = yield* sql<{ readonly count: number }>`
        SELECT COUNT(*) AS count
        FROM orchestration_v2_projection_runs AS run
        JOIN orchestration_v2_projection_threads AS thread ON thread.thread_id = run.thread_id
        WHERE json_extract(thread.payload_json, '$.lineage.parentThreadId') = ${ownerThreadId}
          AND json_extract(thread.payload_json, '$.lineage.comment.commentId') IS NOT NULL
          AND run.requested_at >= ${day}
      `;
      return rows[0]?.count ?? Number.POSITIVE_INFINITY;
    },
    Effect.orElseSucceed(() => Number.POSITIVE_INFINITY),
  );

  const setCheck = Effect.fn("CommentService.setCheck")(function* (
    comment: Comment,
    update: {
      readonly state: "off" | "failed";
      readonly reason?: string;
      readonly expectedStates?: ReadonlyArray<Comment["check"]["state"]>;
    },
  ) {
    yield* dispatchQuiet({
      type: "comment.check.update",
      commandId: CommandId.make(
        yield* newId(`server:comment-check:${comment.threadId}:${comment.id}`),
      ),
      threadId: comment.threadId,
      commentId: comment.id,
      state: update.state,
      ...(update.reason === undefined ? {} : { reason: update.reason }),
      ...(update.expectedStates === undefined ? {} : { expectedStates: update.expectedStates }),
    });
  });

  const settle = Effect.fn("CommentService.settle")(function* (
    comment: Comment,
    messageId: MessageId,
    outcome: "no-verdict" | "failed" | "waiting" | "resumed",
  ) {
    yield* dispatchQuiet({
      type: "comment.check.settle",
      commandId: CommandId.make(
        yield* newId(`server:comment-settle:${comment.threadId}:${comment.id}`),
      ),
      threadId: comment.threadId,
      commentId: comment.id,
      messageId,
      outcome,
    });
  });

  // Claims the check for one fork turn, then sends that turn. The claim names the turn's message,
  // so only that turn's verdict or end can settle it.
  const startCheck = Effect.fn("CommentService.startCheck")(function* (
    owner: OrchestrationV2AppThread,
    state: ThreadComments,
    comment: Comment,
  ) {
    const entries = state.entries.filter((entry) => entry.commentId === comment.id);
    const ordinal = comment.check.ordinal ?? latestAskedOrdinal(entries);
    const existingFork =
      comment.check.forkThreadId === null
        ? null
        : yield* threads.getThreadRecords(comment.check.forkThreadId, []).pipe(
            Effect.map(({ thread }) => (thread.deletedAt === null ? thread : null)),
            Effect.orElseSucceed(() => null),
          );
    const forkThreadId =
      existingFork?.id ?? ThreadId.make(yield* newId(`comment-check:${owner.id}`));
    if (existingFork === null)
      yield* orchestrator.dispatch({
        type: "thread.fork",
        commandId: CommandId.make(yield* newId(`server:comment-fork:${owner.id}:${comment.id}`)),
        sourceThreadId: owner.id,
        targetThreadId: forkThreadId,
        sourcePoint: { type: "latest_stable" },
        sideChat: true,
        comment: { commentId: comment.id },
        title: `Comment #${commentNumber(comment.id)}`,
        createdBy: "system",
        creationSource: "server",
      });
    const { messages } = yield* threads.getThreadRecords(owner.id, ["messages"], {
      messageIds: [comment.anchor.messageId],
    });
    const text = renderCheckTurn({
      comments: state.comments,
      entries: state.entries,
      comment,
      ordinal,
      passage: commentPassage(comment.anchor, messages[0]?.text ?? null),
      // A new fork reads every comment; a continued one reads what changed since its last turn.
      since: existingFork === null ? undefined : comment.check.readThrough,
    });
    const messageId = MessageId.make(yield* newId(`message:comment-check:${forkThreadId}`));
    const claimed = yield* orchestrator.dispatch({
      type: "comment.check.start",
      commandId: CommandId.make(yield* newId(`server:comment-claim:${owner.id}:${comment.id}`)),
      threadId: owner.id,
      commentId: comment.id,
      ordinal,
      forkThreadId,
      messageId,
      readThrough: latestCommentChange(state),
    });
    // The check moved on (resolved, or claimed by another start) while this one prepared.
    if (claimed.storedEvents.length === 0) return;
    yield* threads
      .sendToThread({
        origin: { kind: "user" },
        projectId: owner.projectId,
        commandId: CommandId.make(yield* newId(`server:comment-check-turn:${forkThreadId}`)),
        threadId: forkThreadId,
        messageId,
        text,
        attachments: [],
        mode: "queue",
        createdBy: "system",
        creationSource: "server",
      })
      .pipe(Effect.tapCause(() => settle(comment, messageId, "failed")));
  });

  const startChecks: CommentService["Service"]["startChecks"] = Effect.fn(
    "CommentService.startChecks",
  )(
    function* (input) {
      yield* checksLock.withPermits(1)(
        Effect.gen(function* () {
          const settings = yield* serverSettings.getSettings.pipe(Effect.orDie);
          const state = yield* commentsOf(input.threadId);
          const { thread: owner } = yield* threads.getThreadRecords(input.threadId, []);
          let running = state.comments.filter(
            (comment) => comment.check.state === "running",
          ).length;
          let startedToday = yield* checksStartedToday(owner.id);
          for (const comment of state.comments) {
            if (comment.check.state !== "queued") continue;
            const requested = comment.check.requested === true;
            if (
              settings.commentChecks === "off" ||
              (settings.commentChecks === "on-request" && !requested)
            ) {
              yield* setCheck(comment, {
                state: "off",
                reason:
                  settings.commentChecks === "off"
                    ? "Checks are off in Settings."
                    : "Checks run on request.",
                expectedStates: ["queued"],
              });
              continue;
            }
            if (!requested && startedToday >= DAILY_CHECKS_PER_THREAD) {
              yield* setCheck(comment, {
                state: "off",
                reason: `This thread started ${DAILY_CHECKS_PER_THREAD} checks today, so checks run only when you ask until tomorrow.`,
                expectedStates: ["queued"],
              });
              continue;
            }
            if (running >= CHECKS_PER_THREAD) continue;
            // The check compares against the quick answer, so it waits for that answer; the
            // comment's own check effect runs after it.
            const quick = state.entries.find(
              (entry) =>
                entry.commentId === comment.id &&
                entry.kind === "answer" &&
                entry.author.kind === "quick" &&
                entry.answers === comment.check.ordinal,
            );
            if (quick?.status === "streaming") continue;
            yield* startCheck(owner, state, comment).pipe(
              Effect.catchCause((cause) =>
                Cause.hasInterruptsOnly(cause)
                  ? Effect.interrupt
                  : Effect.logWarning("comment check failed to start", { cause }).pipe(
                      Effect.andThen(
                        setCheck(comment, {
                          state: "failed",
                          reason: "The check could not start.",
                          expectedStates: ["queued"],
                        }),
                      ),
                    ),
              ),
            );
            running += 1;
            startedToday += 1;
          }
        }),
      );
    },
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning("comment checks failed to start", { cause }),
    ),
  );

  // The fork turn that is running now, which is the only one allowed to answer.
  const activeForkMessage = Effect.fn("CommentService.activeForkMessage")(function* (
    forkThreadId: ThreadId,
  ) {
    const { runs } = yield* threads
      .getThreadRecords(forkThreadId, ["runs"])
      .pipe(Effect.orElseSucceed(() => ({ runs: [] })));
    return runs.findLast((run) => !isTerminalRunStatus(run.status))?.userMessageId ?? null;
  });

  const recordVerdict: CommentService["Service"]["recordVerdict"] = Effect.fn(
    "CommentService.recordVerdict",
  )(function* (input) {
    const comment = yield* projections
      .getCommentByForkThread(input.callerThreadId)
      .pipe(Effect.orElseSucceed(() => null));
    if (comment === null || comment.id !== input.commentId)
      return yield* new CommentServiceError({
        reason: `Only the check started for comment ${input.commentId} can answer it, and this thread is not that check.`,
      });
    const messageId = yield* activeForkMessage(input.callerThreadId);
    if (
      messageId === null ||
      comment.check.state !== "running" ||
      comment.check.ordinal === undefined
    )
      return yield* new CommentServiceError({
        reason: `No check of comment ${comment.id} is running in this turn, so there is nothing to answer.`,
      });
    yield* orchestrator
      .dispatch({
        type: "comment.verdict.record",
        commandId: CommandId.make(
          yield* newId(`server:comment-verdict:${comment.threadId}:${comment.id}`),
        ),
        threadId: comment.threadId,
        commentId: comment.id,
        forkThreadId: input.callerThreadId,
        messageId,
        ordinal: comment.check.ordinal,
        verdict: input.verdict,
        ...(input.answer === undefined ? {} : { answer: input.answer }),
        ...(input.note === undefined || input.note.trim() === ""
          ? {}
          : { note: input.note.trim() }),
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new CommentServiceError({
              reason:
                cause.message.length > 0 ? cause.message : "The verdict could not be recorded.",
            }),
        ),
      );
    return {
      commentId: comment.id,
      state:
        input.verdict === "confirmed"
          ? "confirmed"
          : input.verdict === "revised"
            ? "revised"
            : "no-verdict",
    };
  });

  const read: CommentService["Service"]["read"] = Effect.fn("CommentService.read")(
    function* (input) {
      const caller = yield* threads
        .getThreadRecords(input.callerThreadId, [])
        .pipe(
          Effect.mapError(
            () => new CommentServiceError({ reason: "The calling thread is unknown." }),
          ),
        );
      const ownerThreadId =
        caller.thread.lineage.comment !== undefined && caller.thread.lineage.parentThreadId !== null
          ? caller.thread.lineage.parentThreadId
          : caller.thread.id;
      const state = yield* commentsOf(ownerThreadId);
      const wanted = input.ids === undefined ? null : new Set<string>(input.ids);
      const missing = input.ids?.filter(
        (id) => !state.comments.some((comment) => comment.id === id),
      );
      if (missing !== undefined && missing.length > 0)
        return yield* new CommentServiceError({
          reason: `This thread has no comment ${missing.join(", ")}.`,
        });
      return state.comments
        .filter(
          (comment) =>
            (wanted === null || wanted.has(comment.id)) &&
            (input.open !== true || comment.state === "open"),
        )
        .map((comment) => ({
          comment,
          entries: state.entries.filter((entry) => entry.commentId === comment.id),
        }));
    },
  );

  // A check turn that ended without a verdict, or whose run failed, settles here. Only the run
  // the claim names counts; an earlier turn of the same fork ending changes nothing.
  const settleCheck = Effect.fn("CommentService.settleCheck")(function* (
    forkThreadId: ThreadId,
    run: { readonly status: string; readonly userMessageId: MessageId | null },
  ) {
    const comment = yield* projections
      .getCommentByForkThread(forkThreadId)
      .pipe(Effect.orElseSucceed(() => null));
    if (comment === null) return;
    const claim = comment.check.messageId;
    if (comment.check.state === "running" && claim !== undefined && run.userMessageId === claim)
      yield* settle(comment, claim, run.status === "completed" ? "no-verdict" : "failed");
    yield* startChecks({ threadId: comment.threadId });
  });

  // A running check that asks for an approval waits on the person; its card says so.
  const noteWaiting = Effect.fn("CommentService.noteWaiting")(function* (
    forkThreadId: ThreadId,
    pending: boolean,
  ) {
    const comment = yield* projections
      .getCommentByForkThread(forkThreadId)
      .pipe(Effect.orElseSucceed(() => null));
    const claim = comment?.check.messageId;
    if (comment === null || claim === undefined || comment.check.state !== "running") return;
    if ((comment.check.waiting === true) === pending) return;
    yield* settle(comment, claim, pending ? "waiting" : "resumed");
  });

  const recover = Effect.gen(function* () {
    // Sessions belong to the process that started them.
    const answerers = yield* sql<{ readonly thread_id: string }>`
      SELECT thread_id FROM orchestration_v2_projection_threads
      WHERE deleted_at IS NULL AND json_extract(payload_json, '$.lineage.commentAnswerer') = 1
    `;
    for (const row of answerers)
      yield* dispatchQuiet({
        type: "thread.delete",
        commandId: CommandId.make(yield* newId(`server:comment-answerer-orphan:${row.thread_id}`)),
        threadId: ThreadId.make(row.thread_id),
      });
    const running = yield* sql<{ readonly fork_thread_id: string }>`
      SELECT json_extract(payload_json, '$.check.forkThreadId') AS fork_thread_id
      FROM orchestration_v2_projection_comments
      WHERE check_state = 'running'
    `;
    for (const row of running) {
      const forkThreadId = ThreadId.make(row.fork_thread_id);
      const { runs } = yield* threads
        .getThreadRecords(forkThreadId, ["runs"])
        .pipe(Effect.orElseSucceed(() => ({ runs: [] })));
      // A claim whose turn never started or already ended is settled as failed.
      const latest = runs.at(-1);
      if (latest === undefined || isTerminalRunStatus(latest.status)) {
        const comment = yield* projections
          .getCommentByForkThread(forkThreadId)
          .pipe(Effect.orElseSucceed(() => null));
        const claim = comment?.check.messageId;
        if (comment !== null && claim !== undefined) yield* settle(comment, claim, "failed");
        if (comment !== null) yield* startChecks({ threadId: comment.threadId });
      }
    }
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning("comment recovery failed", { cause }),
    ),
  );

  const start: CommentService["Service"]["start"] = Effect.fn("CommentService.start")(function* () {
    yield* forkInService(
      Stream.runForEach(orchestrator.streamDomainEvents, (event) => {
        const reaction =
          event.type === "run.updated" && isTerminalRunStatus(event.payload.status)
            ? settleCheck(event.threadId, event.payload)
            : event.type === "runtime-request.updated"
              ? noteWaiting(event.threadId, event.payload.status === "pending")
              : null;
        if (reaction === null) return Effect.void;
        return reaction.pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning("comment check settle failed", { cause }),
          ),
        );
      }).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("comment check event stream failed", { cause }),
        ),
      ),
    );
    yield* forkInService(recover);
  });

  return CommentService.of({
    answerQuickly,
    startChecks,
    warm,
    recordVerdict,
    read,
    start,
  });
});

export const layer = Layer.effect(CommentService, make);
