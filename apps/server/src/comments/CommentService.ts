import {
  CommandId,
  DIFF_COMMENT_LINES_MAX_LENGTH,
  MessageId,
  ThreadId,
  commentNumber,
  currentCommentBase,
  isListedThreadLineage,
  type Comment,
  type CommentBase,
  type CommentEntry,
  type CommentId,
  type DiffCommentAnchor,
  type DiffCommentTarget,
  type ModelSelection,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type ProviderInstanceId,
  type ThreadComments,
  type ThreadPullRequestKey,
} from "@weave/contracts";
import { diffCommentText, fileSideLines } from "@weave/shared/commentAnchors";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as PullRequestReviewGuides from "../persistence/PullRequestReviewGuides.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import { pullRequestSyncKey } from "../pullRequest/pullRequestSyncKey.ts";
import {
  reviseReviewGuide,
  type ReviewGuideStopEdit,
} from "../pullRequest/pullRequestReviewGuideRevise.ts";
import { sourceControlDefinitions } from "../sourceControl/sourceControlDefinitions.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import {
  COMMENT_FILE_MAX_BYTES,
  agentCommentLines,
  commentPathProblem,
  remotesNamingRepository,
  sameCommentLines,
} from "./commentPostLines.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  COMMENT_QUICK_MODEL,
  absorbedSetDifference,
  holdsCheckSlot,
  latestAskedOrdinal,
  nextRebuildBaseId,
  rebuildCandidates,
  verdictTurn,
} from "./commentDecisions.ts";
import {
  COMMENT_LEDGER_BUDGET_CHARS,
  anchorPassage,
  assembleCommentLedger,
  latestCommentChange,
  renderAnswererPrimer,
  renderCheckTurn,
  renderConversationForAnswerer,
  renderQuickAnswerPrompt,
  renderRebuildTurn,
  unabsorbedEntries,
  type RebuildGuide,
} from "./commentPrompts.ts";
import { makeCommentAnswerPool, makeWarmGate, type PoolSlot } from "./commentAnswerPool.ts";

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
/** How long a comment waits for a busy pool before its answer fails. */
const POOL_WAIT_TIMEOUT = Duration.seconds(30);
/** A thread starts at most one warm-up in this window, because each may start a paid session. */
const WARM_INTERVAL = Duration.minutes(4);
/** A rebuild whose turn ends without completing is tried this many times before it waits for Retry. */
const REBUILD_ATTEMPTS = 2;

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

/** Stop edits a rebuild makes to one pull request's guide. */
export interface RebuildGuideEdits {
  readonly pullRequest: number;
  readonly edits: ReadonlyArray<ReviewGuideStopEdit>;
}

export interface RebuildCompletion {
  readonly baseId: string;
  readonly absorbed: number;
  readonly guides: ReadonlyArray<{
    readonly pullRequest: number;
    readonly revised: boolean;
    readonly reason?: string;
  }>;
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
    /**
     * Starts a rebuild when enough checked comments wait, or at once when the person asked; a
     * failed rebuild waits for that request.
     */
    readonly rebuild: (input: {
      readonly threadId: ThreadId;
      readonly requested: boolean;
    }) => Effect.Effect<void>;
    /** Records a rebuild's digest and guide edits; only the rebuild's own claimed turn may call it. */
    readonly completeRebuild: (input: {
      readonly callerThreadId: ThreadId;
      readonly absorbed: ReadonlyArray<CommentId>;
      readonly digest: string;
      readonly guideEdits: ReadonlyArray<RebuildGuideEdits>;
    }) => Effect.Effect<RebuildCompletion, CommentServiceError>;
    /** Posts an agent's comment on lines of a file in the calling thread's workspace. */
    readonly post: (input: {
      readonly callerThreadId: ThreadId;
      readonly path: string;
      readonly start: number;
      readonly end: number;
      readonly text: string;
      /** The exact text of lines `start` to `end`, one per line, as the agent read them. */
      readonly lines: string;
      readonly pullRequest?: number | undefined;
    }) => Effect.Effect<{ readonly id: CommentId }, CommentServiceError>;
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
  /** The base whose digest the session has read. */
  seenBase: string | null;
  answers: number;
  primed: boolean;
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
  const projects = yield* ProjectStore.ProjectStoreV2;
  const identities = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
  const guides = yield* PullRequestReviewGuides.PullRequestReviewGuideRepository;
  const git = yield* GitVcsDriver.GitVcsDriver;

  // Warm-ups outlive the answer that triggers them, so they run in the service's own scope.
  const serviceScope = yield* Effect.scope;
  const forkInService = <A, E>(effect: Effect.Effect<A, E>) =>
    forkParked(effect).pipe(Scope.provide(serviceScope));
  const warmAllowed = makeWarmGate(WARM_INTERVAL);
  const checksLock = yield* Semaphore.make(1);
  const rebuildLock = yield* Semaphore.make(1);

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

  const pool = yield* makeCommentAnswerPool({
    size: serverSettings.getSettings.pipe(
      Effect.map((settings) => settings.commentAnswerPoolSize),
      Effect.orElseSucceed(() => 1),
    ),
    create: Effect.fn("CommentService.createSession")(function* (ownerThreadId: ThreadId) {
      const instanceId = yield* answererInstance;
      if (instanceId === null)
        return yield* new CommentServiceError({ reason: "Quick answers need a Claude provider." });
      const { thread: owner } = yield* threads.getThreadRecords(ownerThreadId, []);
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
        seenBase: null,
        answers: 0,
        primed: false,
        failed: false,
      };
      return session;
    }),
    retire: Effect.fn("CommentService.retireSession")(function* (session: AnswerSession) {
      yield* dispatchQuiet({
        type: "thread.delete",
        commandId: CommandId.make(
          yield* newId(`server:comment-answerer-retire:${session.threadId}`),
        ),
        threadId: session.threadId,
      });
    }),
    waitTimeout: POOL_WAIT_TIMEOUT,
  });

  const release = Effect.fn("CommentService.release")(function* (
    slot: PoolSlot<AnswerSession>,
    session: AnswerSession,
  ) {
    const spent = session.answers >= ANSWERS_PER_SESSION;
    yield* pool.release(slot, { retire: session.failed || spent });
    // Start the replacement now so the next comment finds it warm.
    if (spent && !session.failed)
      yield* Effect.forkIn(
        warmNow({ threadId: session.ownerThreadId, replacing: true }),
        serviceScope,
      );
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
  const warmNow: (input: {
    readonly threadId: ThreadId;
    readonly replacing?: boolean;
  }) => Effect.Effect<void> = Effect.fn("CommentService.warmNow")(
    function* (input: { readonly threadId: ThreadId; readonly replacing?: boolean }) {
      const instanceId = yield* answererInstance;
      if (instanceId === null) return;
      // A warm-up that finds no session starts a paid one, so each thread gets one at most
      // every four minutes; replacing a spent session is not limited.
      if (input.replacing !== true && !(yield* warmAllowed(input.threadId))) return;
      const { thread: owner, conversation } = yield* conversationOf(input.threadId);
      const slot = yield* pool.acquire(owner.id, { unlessPresent: true });
      if (slot === null || slot.session === null) return;
      const session = slot.session;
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
        Effect.ensuring(release(slot, session)),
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
      const anchor = comment.anchor;
      const message =
        anchor.kind === "message"
          ? conversation.find((candidate) => candidate.id === anchor.messageId)
          : undefined;
      const passage = anchorPassage(anchor, message?.text ?? null);
      const base = currentCommentBase(state.bases);
      const slot = yield* pool
        .acquire(owner.id)
        .pipe(Effect.catchTags({ CommentAnswerPoolBusyError: () => Effect.succeed(null) }));
      if (slot === null || slot.session === null)
        return yield* fail("Every quick-answer session is busy. Retry in a moment.");
      const session = slot.session;
      yield* Effect.gen(function* () {
        const earlier = state.comments
          .filter((other) => other.id !== comment.id)
          .map((other) => ({
            comment: other,
            entries: unabsorbedEntries(
              other,
              state.entries.filter((entry) => entry.commentId === other.id),
            ).filter(
              (entry) => entry.status === "complete" && !session.seenEntries.has(entryKey(entry)),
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
            digest: base === null || session.seenBase === base.id ? null : base.digest,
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
        if (base !== null) session.seenBase = base.id;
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
        Effect.ensuring(release(slot, session)),
      );
    },
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning("comment quick answer failed", { cause }),
    ),
  );

  // Counts every check and rebuild turn started today, requested ones included. A count it cannot read is
  // treated as over the cap, so a broken query never lets checks run unbounded.
  const checksStartedToday = Effect.fn("CommentService.checksStartedToday")(
    function* (ownerThreadId: ThreadId) {
      const day = DateTime.formatIsoDateUtc(yield* DateTime.now);
      const rows = yield* sql<{ readonly count: number }>`
        SELECT COUNT(*) AS count
        FROM orchestration_v2_projection_runs AS run
        JOIN orchestration_v2_projection_threads AS thread ON thread.thread_id = run.thread_id
        WHERE json_extract(thread.payload_json, '$.lineage.parentThreadId') = ${ownerThreadId}
          AND (
            json_extract(thread.payload_json, '$.lineage.comment.commentId') IS NOT NULL
            OR json_extract(thread.payload_json, '$.lineage.commentBase.baseId') IS NOT NULL
          )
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
    const anchor = comment.anchor;
    const messageText =
      anchor.kind === "message"
        ? ((yield* threads.getThreadRecords(owner.id, ["messages"], {
            messageIds: [anchor.messageId],
          })).messages[0]?.text ?? null)
        : null;
    const base = currentCommentBase(state.bases);
    const text = renderCheckTurn({
      comments: state.comments,
      entries: state.entries,
      comment,
      ordinal,
      passage: anchorPassage(anchor, messageText),
      digest: base === null ? null : { text: base.digest, updatedAt: base.updatedAt },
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
          let running = state.comments.filter(holdsCheckSlot).length;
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
      yield* startRebuild({ threadId: input.threadId, requested: false, retry: false });
    },
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning("comment checks failed to start", { cause }),
    ),
  );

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
    const running = yield* projections
      .getRunningTurnContext(input.callerThreadId)
      .pipe(Effect.orElseSucceed(() => ({ run: undefined })));
    const turn = verdictTurn({ comment, run: running.run });
    if (turn === null || comment.check.state !== "running")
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
        messageId: turn.messageId,
        ordinal: turn.ordinal,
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
        (caller.thread.lineage.comment !== undefined ||
          caller.thread.lineage.commentBase !== undefined) &&
        caller.thread.lineage.parentThreadId !== null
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

  // A check turn's run ending frees its slot, keeping a verdict it gave and settling one that gave
  // none. Only the run the claim names counts; an earlier turn of the same fork changes nothing.
  const settleCheck = Effect.fn("CommentService.settleCheck")(function* (
    forkThreadId: ThreadId,
    run: { readonly status: string; readonly userMessageId: MessageId | null },
  ) {
    const comment = yield* projections
      .getCommentByForkThread(forkThreadId)
      .pipe(Effect.orElseSucceed(() => null));
    if (comment === null) {
      const base = yield* projections
        .getCommentBaseByForkThread(forkThreadId)
        .pipe(Effect.orElseSucceed(() => null));
      if (base !== null) yield* settleRebuildRun(base, run);
      return;
    }
    const claim = comment.check.messageId;
    if (claim !== undefined && run.userMessageId === claim)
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
      WHERE json_extract(payload_json, '$.check.messageId') IS NOT NULL
    `;
    for (const row of running) {
      const forkThreadId = ThreadId.make(row.fork_thread_id);
      const comment = yield* projections
        .getCommentByForkThread(forkThreadId)
        .pipe(Effect.orElseSucceed(() => null));
      const claim = comment?.check.messageId;
      if (comment === null || claim === undefined) continue;
      const { runs } = yield* threads
        .getThreadRecords(forkThreadId, ["runs"])
        .pipe(Effect.orElseSucceed(() => ({ runs: [] })));
      // A claimed turn with no run, or whose run already ended, frees its slot; a live one settles when it ends.
      const claimedRun = runs.find((run) => run.userMessageId === claim);
      if (claimedRun === undefined) yield* settle(comment, claim, "failed");
      else if (isTerminalRunStatus(claimedRun.status))
        yield* settle(comment, claim, claimedRun.status === "completed" ? "no-verdict" : "failed");
      else continue;
      yield* startChecks({ threadId: comment.threadId });
    }
    const rebuilding = yield* sql<{ readonly fork_thread_id: string }>`
      SELECT fork_thread_id FROM orchestration_v2_projection_comment_bases
      WHERE status = 'rebuilding' AND fork_thread_id IS NOT NULL
    `;
    for (const row of rebuilding) {
      const forkThreadId = ThreadId.make(row.fork_thread_id);
      const base = yield* projections
        .getCommentBaseByForkThread(forkThreadId)
        .pipe(Effect.orElseSucceed(() => null));
      if (base?.messageId === undefined) continue;
      const { runs } = yield* threads
        .getThreadRecords(forkThreadId, ["runs"])
        .pipe(Effect.orElseSucceed(() => ({ runs: [] })));
      const claimedRun = runs.find((run) => run.userMessageId === base.messageId);
      if (claimedRun === undefined)
        yield* settleRebuildRun(base, { status: "failed", userMessageId: base.messageId });
      else if (isTerminalRunStatus(claimedRun.status)) yield* settleRebuildRun(base, claimedRun);
    }
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning("comment recovery failed", { cause }),
    ),
  );

  const guideKeyFor = Effect.fn("CommentService.guideKeyFor")(function* (
    target: Extract<DiffCommentTarget, { readonly type: "pullRequest" }>,
  ) {
    const project = yield* projects.getShell(target.projectId).pipe(
      Effect.map(Option.getOrUndefined),
      Effect.orElseSucceed(() => undefined),
    );
    const identity =
      project === undefined ? null : yield* identities.resolve(project.workspaceRoot);
    return pullRequestSyncKey(
      {
        projectId: target.projectId,
        repository: target.repository,
        number: target.number,
        ...(target.host === undefined ? {} : { host: target.host }),
      },
      identity,
    );
  });

  // The stored guides of the pull requests the comments were made on, keyed as the guide store
  // keys them. A guide that cannot be read is left out rather than failing the rebuild.
  const guidesForRebuild = Effect.fn("CommentService.guidesForRebuild")(function* (
    state: ThreadComments,
    commentIds: ReadonlyArray<CommentId>,
  ) {
    const keys = new Map<string, ThreadPullRequestKey>();
    for (const id of commentIds) {
      const anchor = state.comments.find((comment) => comment.id === id)?.anchor;
      if (anchor?.kind !== "diff" || anchor.target.type !== "pullRequest") continue;
      const key = yield* guideKeyFor(anchor.target);
      if (key !== null) keys.set(`${key.host}/${key.repository}#${key.number}`, key);
    }
    const found: Array<RebuildGuide & { readonly key: ThreadPullRequestKey }> = [];
    for (const key of keys.values()) {
      const guide = yield* guides.get(key).pipe(
        Effect.map(Option.getOrNull),
        Effect.orElseSucceed(() => null),
      );
      if (guide !== null)
        found.push({ key, number: key.number, repository: key.repository, guide });
    }
    return found;
  });

  const settleRebuild = Effect.fn("CommentService.settleRebuild")(function* (
    base: CommentBase,
    messageId: MessageId,
    reason: string,
  ) {
    yield* dispatchQuiet({
      type: "comment-base.rebuild.settle",
      commandId: CommandId.make(yield* newId(`server:comment-rebuild-settle:${base.threadId}`)),
      threadId: base.threadId,
      baseId: base.id,
      messageId,
      reason,
    });
  });

  // Claims the rebuild first, so the frozen set and the turn that may complete it are recorded
  // before any fork exists; a start that loses the claim makes nothing.
  const startRebuild = Effect.fn("CommentService.startRebuild")(
    function* (input: {
      readonly threadId: ThreadId;
      /** The person asked (Retry): runs whatever is ready, even after a failure. */
      readonly requested: boolean;
      /** A failed attempt's automatic retry. */
      readonly retry: boolean;
    }) {
      yield* rebuildLock.withPermits(1)(
        Effect.gen(function* () {
          const settings = yield* serverSettings.getSettings.pipe(Effect.orDie);
          // Automatic rebuilds follow automatic checks; on request or off, only the person starts
          // one. Each is a paid turn, so it counts against the daily cap like a check.
          if (!input.requested && settings.commentChecks !== "always") return;
          if (
            !input.requested &&
            (yield* checksStartedToday(input.threadId)) >= DAILY_CHECKS_PER_THREAD
          )
            return;
          const state = yield* commentsOf(input.threadId);
          const bases = state.bases ?? [];
          if (bases.some((base) => base.status === "rebuilding")) return;
          const baseId = nextRebuildBaseId(bases);
          const pending = bases.find((base) => base.id === baseId);
          if (pending?.status === "failed" && !input.requested && !input.retry) return;
          const candidates = rebuildCandidates(state);
          if (candidates.length === 0) return;
          const current = currentCommentBase(bases);
          const overBudget =
            assembleCommentLedger({
              comments: state.comments,
              entries: state.entries,
              newest: null,
              digest:
                current === null ? null : { text: current.digest, updatedAt: current.updatedAt },
              budgetChars: Number.POSITIVE_INFINITY,
            }).length >= COMMENT_LEDGER_BUDGET_CHARS;
          const minimum = input.requested || input.retry ? 1 : settings.commentRebuildAfter;
          if (candidates.length < minimum && !overBudget) return;
          const { thread: owner } = yield* threads.getThreadRecords(input.threadId, []);
          const rebuildGuides = yield* guidesForRebuild(
            state,
            candidates.map((item) => item.commentId),
          );
          const forkThreadId = ThreadId.make(yield* newId(`comment-rebuild:${owner.id}`));
          const messageId = MessageId.make(yield* newId(`message:comment-rebuild:${forkThreadId}`));
          const claimed = yield* orchestrator.dispatch({
            type: "comment-base.rebuild.start",
            commandId: CommandId.make(yield* newId(`server:comment-rebuild:${owner.id}`)),
            threadId: owner.id,
            baseId,
            forkThreadId,
            messageId,
            guides: rebuildGuides.map(({ key, guide }) => ({ ...key, headSha: guide.headSha })),
            minimum,
            overBudget,
          });
          if (claimed.storedEvents.length === 0) return;
          const frozen = yield* commentsOf(owner.id);
          const base = frozen.bases?.find((candidate) => candidate.id === baseId);
          if (base === undefined) return;
          yield* Effect.gen(function* () {
            yield* orchestrator.dispatch({
              type: "thread.fork",
              commandId: CommandId.make(yield* newId(`server:comment-rebuild-fork:${owner.id}`)),
              sourceThreadId: owner.id,
              targetThreadId: forkThreadId,
              sourcePoint: { type: "latest_stable" },
              sideChat: true,
              commentBase: { baseId },
              title: `Comment rebuild ${baseId}`,
              createdBy: "system",
              creationSource: "server",
            });
            yield* threads.sendToThread({
              origin: { kind: "user" },
              projectId: owner.projectId,
              commandId: CommandId.make(
                yield* newId(`server:comment-rebuild-turn:${forkThreadId}`),
              ),
              threadId: forkThreadId,
              messageId,
              text: renderRebuildTurn({
                baseId,
                digest: current?.digest ?? "",
                comments: frozen.comments,
                entries: frozen.entries,
                absorbing: base.absorbing,
                guides: rebuildGuides,
              }),
              attachments: [],
              mode: "queue",
              createdBy: "system",
              creationSource: "server",
            });
          }).pipe(
            Effect.tapCause(() => settleRebuild(base, messageId, "The rebuild could not start.")),
          );
        }),
      );
    },
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning("comment rebuild failed to start", { cause }),
    ),
  );

  const rebuild: CommentService["Service"]["rebuild"] = (input) =>
    startRebuild({ ...input, retry: false });

  // A rebuild turn's run ending without completing fails the attempt, retried once.
  const settleRebuildRun = Effect.fn("CommentService.settleRebuildRun")(function* (
    base: CommentBase,
    run: { readonly status: string; readonly userMessageId: MessageId | null },
  ) {
    if (base.status !== "rebuilding" || base.messageId === undefined) return;
    if (run.userMessageId !== base.messageId) return;
    yield* settleRebuild(
      base,
      base.messageId,
      run.status === "completed"
        ? "The rebuild ended without recording its digest."
        : "The rebuild stopped before it finished.",
    );
    if (base.attempts < REBUILD_ATTEMPTS)
      yield* startRebuild({ threadId: base.threadId, requested: false, retry: true });
  });

  const completeRebuild: CommentService["Service"]["completeRebuild"] = Effect.fn(
    "CommentService.completeRebuild",
  )(function* (input) {
    const base = yield* projections
      .getCommentBaseByForkThread(input.callerThreadId)
      .pipe(Effect.orElseSucceed(() => null));
    if (base === null || base.status !== "rebuilding" || base.messageId === undefined)
      return yield* new CommentServiceError({
        reason: "Only a running comment rebuild can record a digest, and this thread is not one.",
      });
    const running = yield* projections
      .getRunningTurnContext(input.callerThreadId)
      .pipe(Effect.orElseSucceed(() => ({ run: undefined })));
    if (running.run?.userMessageId !== base.messageId)
      return yield* new CommentServiceError({
        reason: `This turn is not running rebuild ${base.id}; it finished or a newer attempt replaced it.`,
      });
    const { missing, extra } = absorbedSetDifference(base.absorbing, input.absorbed);
    if (missing.length > 0 || extra.length > 0)
      return yield* new CommentServiceError({
        reason: [
          `absorbed must list exactly the ${base.absorbing.length} comments in this rebuild.`,
          missing.length > 0 ? `Missing: ${missing.join(", ")}.` : "",
          extra.length > 0 ? `Not in this rebuild: ${extra.join(", ")}.` : "",
        ]
          .filter((part) => part !== "")
          .join(" "),
      });
    // Edits are checked before the digest is recorded, so the agent can fix them in this turn.
    const planned: Array<{
      readonly pullRequest: number;
      readonly key: ThreadPullRequestKey;
      readonly edits: ReadonlyArray<ReviewGuideStopEdit>;
    }> = [];
    for (const group of input.guideEdits) {
      if (group.edits.length === 0) continue;
      const shown = base.guides.filter((guide) => guide.number === group.pullRequest);
      if (shown.length !== 1)
        return yield* new CommentServiceError({
          reason: `This rebuild was shown no guide for pull request #${group.pullRequest}. Guides it was shown: ${base.guides.map((guide) => `#${guide.number}`).join(", ") || "none"}.`,
        });
      const key = {
        host: shown[0]!.host,
        repository: shown[0]!.repository,
        number: shown[0]!.number,
      };
      const stored = yield* guides.get(key).pipe(
        Effect.map(Option.getOrNull),
        Effect.orElseSucceed(() => null),
      );
      const stops = stored?.stops.length ?? 0;
      const badStops = group.edits
        .map((edit) => edit.stop)
        .filter(
          (stop) =>
            stored !== null && stored.headSha === shown[0]!.headSha && (stop < 0 || stop >= stops),
        );
      if (badStops.length > 0)
        return yield* new CommentServiceError({
          reason: `Guide #${group.pullRequest} has stops 0 to ${stops - 1}; there is no stop ${badStops.join(", ")}.`,
        });
      planned.push({ pullRequest: group.pullRequest, key, edits: group.edits });
    }
    const owner = base.threadId;
    yield* orchestrator
      .dispatch({
        type: "comment-base.rebuild.complete",
        commandId: CommandId.make(yield* newId(`server:comment-rebuild-complete:${owner}`)),
        threadId: owner,
        baseId: base.id,
        forkThreadId: input.callerThreadId,
        messageId: base.messageId,
        absorbed: input.absorbed,
        digest: input.digest.trim(),
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new CommentServiceError({
              reason:
                cause.message.length > 0 ? cause.message : "The digest could not be recorded.",
            }),
        ),
      );
    // The digest is recorded; a guide that moved to a new head since keeps its own text.
    const state = yield* commentsOf(owner);
    const revisedAt = DateTime.formatIso(yield* DateTime.now);
    const results: Array<RebuildCompletion["guides"][number]> = [];
    for (const plan of planned) {
      const shown = base.guides.find((guide) => guide.number === plan.pullRequest)!;
      const stored = yield* guides.get(plan.key).pipe(
        Effect.map(Option.getOrNull),
        Effect.orElseSucceed(() => null),
      );
      if (stored === null || stored.headSha !== shown.headSha) {
        results.push({
          pullRequest: plan.pullRequest,
          revised: false,
          reason:
            "The pull request has a newer guide for a newer head, so these edits were not applied.",
        });
        continue;
      }
      const comments = base.absorbing
        .map((item) => state.comments.find((comment) => comment.id === item.commentId))
        .filter(
          (comment): comment is Comment =>
            comment !== undefined &&
            comment.anchor.kind === "diff" &&
            comment.anchor.target.type === "pullRequest" &&
            comment.anchor.target.number === plan.pullRequest,
        )
        .map((comment) => comment.id);
      const revised = reviseReviewGuide(stored, plan.edits, {
        revisedAt,
        threadId: owner,
        comments,
      });
      if ("missingStops" in revised) {
        results.push({
          pullRequest: plan.pullRequest,
          revised: false,
          reason: "A stop it named is gone.",
        });
        continue;
      }
      const written = yield* guides.put(plan.key, revised).pipe(
        Effect.as(true),
        Effect.catchCause((cause) =>
          Effect.logWarning("comment rebuild could not revise a guide", { cause }).pipe(
            Effect.as(false),
          ),
        ),
      );
      results.push(
        written
          ? { pullRequest: plan.pullRequest, revised: true }
          : {
              pullRequest: plan.pullRequest,
              revised: false,
              reason: "The guide could not be saved.",
            },
      );
    }
    return { baseId: base.id, absorbed: base.absorbing.length, guides: results };
  });

  const gitFailure = (reason: string) => () => new CommentServiceError({ reason });

  // Fetches the head the host publishes for a linked pull request into a ref of this request
  // alone, from a remote that names the pull request's repository, and returns its commit. A
  // shared ref such as FETCH_HEAD could be replaced by a concurrent fetch, and another remote
  // may number its pull requests differently.
  const pullRequestHead = Effect.fn("CommentService.pullRequestHead")(function* (
    cwd: string,
    link: { readonly host: string; readonly repository: string; readonly number: number },
  ) {
    const identity = yield* identities.resolve(cwd);
    const ref =
      identity === null
        ? undefined
        : sourceControlDefinitions.get(identity.provider).changeRequestHeadRef?.(link.number);
    if (ref === undefined)
      return yield* new CommentServiceError({
        reason: `This repository's host publishes no head ref for pull request #${link.number}, so its lines cannot be read.`,
      });
    const listing = yield* git
      .execute({ operation: "CommentService.listRemotes", cwd, args: ["remote", "-v"] })
      .pipe(Effect.mapError(gitFailure("Could not list this workspace's remotes.")));
    const remote = remotesNamingRepository(listing.stdout, link.host, link.repository)[0];
    if (remote === undefined)
      return yield* new CommentServiceError({
        reason: `No remote of this workspace fetches from ${link.host}/${link.repository}, so pull request #${link.number}'s head cannot be read.`,
      });
    const privateRef = `refs/weave/comment-post/${yield* random.uuidV4()}`;
    return yield* Effect.gen(function* () {
      yield* git
        .execute({
          operation: "CommentService.fetchPullRequestHead",
          cwd,
          // A remote may be named like an option, such as `--upload-pack=...`.
          args: [
            "fetch",
            "--no-tags",
            "--quiet",
            "--end-of-options",
            remote,
            `+${ref}:${privateRef}`,
          ],
          timeoutMs: 60_000,
        })
        .pipe(Effect.mapError(gitFailure(`Could not fetch pull request #${link.number}'s head.`)));
      const resolved = yield* git
        .execute({
          operation: "CommentService.resolvePullRequestHead",
          cwd,
          args: ["rev-parse", "--verify", `${privateRef}^{commit}`],
        })
        .pipe(
          Effect.mapError(gitFailure(`Could not resolve pull request #${link.number}'s head.`)),
        );
      return resolved.stdout.trim();
    }).pipe(
      Effect.ensuring(
        git
          .execute({
            operation: "CommentService.dropPullRequestHeadRef",
            cwd,
            args: ["update-ref", "-d", privateRef],
            allowNonZeroExit: true,
          })
          .pipe(Effect.ignore),
      ),
    );
  });

  // Reads a file as a commit has it, at most COMMENT_FILE_MAX_BYTES.
  const readCommitFile = Effect.fn("CommentService.readCommitFile")(function* (
    cwd: string,
    commit: string,
    relative: string,
  ) {
    const object = `${commit}:${relative}`;
    const missing = gitFailure(
      `${relative} is not in the pull request's head ${commit.slice(0, 7)}.`,
    );
    const type = yield* git
      .execute({
        operation: "CommentService.commitFileType",
        cwd,
        args: ["cat-file", "-t", object],
      })
      .pipe(Effect.mapError(missing));
    if (type.stdout.trim() !== "blob") return yield* missing();
    const size = yield* git
      .execute({
        operation: "CommentService.commitFileSize",
        cwd,
        args: ["cat-file", "-s", object],
      })
      .pipe(Effect.mapError(missing));
    if (Number(size.stdout.trim()) > COMMENT_FILE_MAX_BYTES)
      return yield* new CommentServiceError({
        reason: `${relative} is larger than 2 MB, too large to comment on.`,
      });
    const blob = yield* git
      .execute({
        operation: "CommentService.commitFileContents",
        cwd,
        args: ["cat-file", "blob", object],
        maxOutputBytes: COMMENT_FILE_MAX_BYTES + 1,
      })
      .pipe(Effect.mapError(missing));
    return blob.stdout;
  });

  const post: CommentService["Service"]["post"] = Effect.fn("CommentService.post")(
    function* (input) {
      const { thread } = yield* threads
        .getThreadRecords(input.callerThreadId, [])
        .pipe(
          Effect.mapError(
            () => new CommentServiceError({ reason: "The calling thread is unknown." }),
          ),
        );
      if (!isListedThreadLineage(thread.lineage) || thread.lineage.comment !== undefined)
        return yield* new CommentServiceError({
          reason: "Only a main thread can post comments; checks, side chats and rebuilds cannot.",
        });
      const running = yield* projections
        .getRunningTurnContext(thread.id)
        .pipe(Effect.orElseSucceed(() => ({ run: undefined })));
      if (running.run === undefined)
        return yield* new CommentServiceError({ reason: "comment_post works only during a turn." });
      const relative = input.path.trim().replaceAll("\\", "/");
      const pathProblem = commentPathProblem(relative);
      if (pathProblem !== null) return yield* new CommentServiceError({ reason: pathProblem });
      const given = agentCommentLines(input.lines, input.start, input.end);
      if ("problem" in given) return yield* new CommentServiceError({ reason: given.problem });
      // A workspace comment keeps the lines the agent read; the server reads no file for it, and
      // the client shows the comment on code only where these lines match the diff.
      let target: DiffCommentTarget = { type: "workspace", scope: "workspace" };
      let text: Pick<DiffCommentAnchor, "lines" | "before" | "after" | "linesFrom"> = {
        lines: given.lines.join("\n"),
        before: "",
        after: "",
        linesFrom: "agent",
      };
      if (input.pullRequest !== undefined) {
        const link = (thread.pullRequests ?? []).find(
          (candidate) => candidate.number === input.pullRequest,
        );
        if (link === undefined)
          return yield* new CommentServiceError({
            reason: `This thread has no linked pull request #${input.pullRequest}.`,
          });
        const cwd =
          thread.worktreePath ??
          (yield* projects.getShell(thread.projectId).pipe(
            Effect.map((project) => Option.getOrUndefined(project)?.workspaceRoot),
            Effect.orElseSucceed(() => undefined),
          ));
        if (cwd === undefined)
          return yield* new CommentServiceError({
            reason: "This thread has no repository to read.",
          });
        // The lines come from the pull request's own head, so the anchor and its head agree.
        const head = yield* pullRequestHead(cwd, link);
        const lines = fileSideLines(yield* readCommitFile(cwd, head, relative));
        const atHead = diffCommentText(lines, input.start, input.end);
        if (atHead === null)
          return yield* new CommentServiceError({
            reason: `Lines ${input.start} to ${input.end} are not in ${relative} at the pull request's head ${head.slice(0, 7)}, which has ${lines.length} lines.`,
          });
        // Compare the whole range: the stored excerpt may be clipped, and a prefix is not a match.
        const range = lines.slice(input.start - 1, input.end).map((line) => line.text);
        if (range.join("\n").length > DIFF_COMMENT_LINES_MAX_LENGTH)
          return yield* new CommentServiceError({
            reason: `Lines ${input.start} to ${input.end} of ${relative} are longer than ${DIFF_COMMENT_LINES_MAX_LENGTH} characters; comment on fewer lines.`,
          });
        if (!sameCommentLines(range, given.lines))
          return yield* new CommentServiceError({
            reason: `Lines ${input.start} to ${input.end} of ${relative} at the pull request's head ${head.slice(0, 7)} read:\n${range.join("\n")}\nPass them exactly as lines.`,
          });
        text = atHead;
        target = {
          type: "pullRequest",
          projectId: thread.projectId,
          host: link.host,
          repository: link.repository,
          number: link.number,
          headSha: head,
        };
      }
      const posted = yield* orchestrator
        .dispatch({
          type: "comment.agent-post",
          commandId: CommandId.make(yield* newId(`server:comment-post:${thread.id}`)),
          threadId: thread.id,
          anchor: {
            kind: "diff",
            target,
            path: relative,
            side: "new",
            start: input.start,
            end: input.end,
            ...text,
          },
          text: input.text,
          runId: running.run.id,
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new CommentServiceError({
                reason:
                  cause.message.length > 0 ? cause.message : "The comment could not be posted.",
              }),
          ),
        );
      const created = posted.storedEvents
        .map((stored) => stored.event)
        .find((event) => event.type === "comment.updated");
      if (created?.type !== "comment.updated")
        return yield* new CommentServiceError({ reason: "The comment could not be posted." });
      return { id: created.payload.id };
    },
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
    rebuild,
    completeRebuild,
    post,
    start,
  });
});

export const layer = Layer.effect(CommentService, make);
