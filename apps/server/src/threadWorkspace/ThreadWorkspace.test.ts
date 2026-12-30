// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";
import { expect, it } from "@effect/vitest";
import {
  GroupError,
  GroupId,
  RunAttemptId,
  RunId,
  TurnItemId,
  MessageId,
  ComposerContextId,
  EnvironmentId,
  EventId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2Run,
  type OrchestrationV2RunAttempt,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2TurnItem,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ServerCommand,
  THREAD_QUESTION_COMMENTS_ARTIFACT_ID,
  THREAD_QUESTIONS_ARTIFACT_ID,
  THREAD_QUESTION_LIST_LIMIT,
  type WaitingItemContextRecord,
  type WaitingItemSummary,
  waitingMirror,
  type ThreadWorkspaceError,
  THREAD_FLAG_COPY_MAX_LENGTH,
  ThreadWorkspace as ThreadWorkspaceSchema,
  type TicketData,
} from "@weave/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import * as ServerConfig from "../config.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as QuestionTargets from "../orchestration-v2/groups/QuestionTargets.ts";
import { emptyProjection, ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import * as TicketTracker from "../ticketTracker/TicketTracker.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { formatComposerContextReference } from "@weave/shared/composerContextReferences";
import * as Workspaces from "./ThreadWorkspace.ts";
import * as QuestionSnoozeWaker from "./QuestionSnoozeWaker.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import fixture from "./testdata/legacy-workspace.json" with { type: "json" };

const threadId = ThreadId.make("thread-test");
const at = DateTime.makeUnsafe("2026-11-05T12:00:00.000Z");
function trackedMessage(id: string): OrchestrationV2ConversationMessage {
  return {
    id: MessageId.make(id),
    threadId,
    runId: null,
    nodeId: null,
    role: "user",
    createdBy: "user",
    creationSource: "web",
    origin: { kind: "user" },
    text: "What resets the counter?",
    attachments: [],
    context: { version: 1, records: [], trackedAsk: { question: "What resets the counter?" } },
    streaming: false,
    createdAt: at,
    updatedAt: at,
  };
}
const harness = Effect.fn("test.workspaceHarness")(function* (options?: {
  remotelyDelegated: true;
}) {
  // The user message of the thread's current turn, as the orchestrator reads it. `sole` says
  // whether it is the one user message since the anchor a caller passes, which `anchors` records.
  const turnMessage = {
    current: null as MessageId | null,
    sole: true,
    correctionRefusal: null as "multiple" | "superseded" | null,
    anchors: [] as Array<string>,
  };
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "thread-workspace-test-" });
  const configContext = yield* Layer.build(ServerConfig.layerTest(root, root));
  const config = Context.get(configContext, ServerConfig.ServerConfig);
  const projection = emptyProjection({
    id: EventId.make("created"),
    type: "thread.created",
    threadId,
    occurredAt: at,
    payload: {
      id: threadId,
      createdBy: "user",
      creationSource: "web",
      projectId: ProjectId.make("project"),
      title: "Thread",
      providerInstanceId: ProviderInstanceId.make("claudeAgent"),
      modelSelection: { instanceId: ProviderInstanceId.make("claudeAgent"), model: "default" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
      ...(options?.remotelyDelegated
        ? {
            delegatedFrom: {
              environmentId: EnvironmentId.make("remote-environment"),
              threadId: ThreadId.make("remote-lead"),
              title: "Lead",
            },
          }
        : {}),
      forkedFrom: null,
      createdAt: at,
      updatedAt: at,
      archivedAt: null,
      deletedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
    },
  });
  let closed = false;
  let staleClosed = false;
  const lastKnown = new Map<string, TicketData>();
  let laneStatus: OrchestrationV2Run["status"] = "running";
  const sends: ThreadManagement.ThreadManagementSendInput[] = [];
  const mirror = { waiting: [] as ReadonlyArray<WaitingItemSummary> };
  const threadState = {
    archivedAt: null as DateTime.Utc | null,
    deletedAt: null as DateTime.Utc | null,
  };
  // The times each prompt count read asked about.
  const promptCountReads: Array<ReadonlyArray<string>> = [];
  const delegatedChildren = new Set<ThreadId>();
  // Like the orchestrator's command receipts: a repeated command id delivers nothing new.
  const delivered: ThreadManagement.ThreadManagementSendInput[] = [];
  const hooks = {
    onSend: (): void => undefined,
    beforeRead: (_id: ThreadId): Effect.Effect<void> => Effect.void,
    beforeTicket: (_key: string): Effect.Effect<void> => Effect.void,
  };
  const messages: OrchestrationV2ConversationMessage[] = [];
  const turnItems: OrchestrationV2TurnItem[] = [];
  // The thread's own runs; another thread id reads as a delegated lane with one run.
  const threadRuns: OrchestrationV2Run[] = [];
  // A provider turn for one of a run's attempts is how a provider's acceptance is recorded.
  const threadAttempts: OrchestrationV2RunAttempt[] = [];
  const threadProviderTurns: OrchestrationV2ProviderTurn[] = [];
  const domainEvents = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
  const run = (): OrchestrationV2Run => ({
    id: RunId.make("run"),
    threadId,
    ordinal: 1,
    providerInstanceId: projection.thread.providerInstanceId,
    modelSelection: projection.thread.modelSelection,
    providerThreadId: null,
    userMessageId: MessageId.make("message"),
    rootNodeId: null,
    activeAttemptId: null,
    status: laneStatus,
    requestedAt: at,
    startedAt: null,
    completedAt: null,
    checkpointId: null,
    contextHandoffId: null,
  });
  const dependencies = Layer.mergeAll(
    Layer.succeed(ServerConfig.ServerConfig, config),
    Layer.succeed(QuestionTargets.QuestionTargets, {
      require: (groupId) =>
        openTargets.has(groupId)
          ? Effect.void
          : Effect.fail(new GroupError({ reason: "group-not-found" })),
    }),
    Layer.succeed(TicketTracker.TicketTracker, {
      isClosed: (key) => hooks.beforeTicket(key).pipe(Effect.map(() => closed)),
      lastKnown: (key) => Effect.sync(() => lastKnown.get(key) ?? null),
      get: (key) =>
        hooks.beforeTicket(key).pipe(
          Effect.map(() => {
            const ticket = {
              key,
              title: "Sample ticket",
              stage: closed || staleClosed ? "closed" : "active",
              terminal: closed || staleClosed,
              url: "https://example.com/ticket",
            };
            lastKnown.set(key, ticket);
            return ticket;
          }),
        ),
    }),
    Layer.mock(ProjectionStoreV2)({
      getThreadHome: (id) => Effect.succeed({ id }),
      hasProfiles: Effect.succeed(false),
    }),
    Layer.mock(Orchestrator.OrchestratorV2)({
      countUserPromptsAfter: (_thread, after) =>
        Effect.sync(() => {
          promptCountReads.push(after);
          return after.map((_, index) => index + 2);
        }),
      getCurrentUserMessageId: (_thread, options) =>
        Effect.sync(() => {
          if (options?.soleSince === undefined) return turnMessage.current;
          turnMessage.anchors.push(options.soleSince);
          return turnMessage.sole ? turnMessage.current : null;
        }),
      getCurrentCorrectionPrompt: () =>
        Effect.sync(() => {
          if (turnMessage.correctionRefusal !== null)
            return { kind: turnMessage.correctionRefusal };
          const message = messages.find(({ id }) => id === turnMessage.current);
          if (message === undefined) return { kind: "missing" as const };
          return {
            kind: "current" as const,
            id: message.id,
            text: message.text,
            createdAt: DateTime.formatIso(message.createdAt),
            attached: message.attachments.length > 0 || (message.context?.records.length ?? 0) > 0,
          };
        }),
      getRunOutlines: (id) =>
        Effect.sync(() =>
          (id === threadId ? threadRuns : [run()]).map((entry) => ({
            ...entry,
            completedAt: entry.completedAt === null ? null : DateTime.formatIso(entry.completedAt),
          })),
        ),
      getThreadRecords: (id, _fields, filter) =>
        hooks.beforeRead(id).pipe(
          Effect.map(() => ({
            ...projection,
            messages: messages.filter(
              ({ createdAt }) =>
                filter?.messagesSince === undefined ||
                DateTime.formatIso(createdAt) >= filter.messagesSince,
            ),
            turnItems,
            thread: {
              ...projection.thread,
              id,
              waiting: mirror.waiting,
              archivedAt: threadState.archivedAt,
              deletedAt: threadState.deletedAt,
              ...(delegatedChildren.has(id)
                ? {
                    lineage: {
                      parentThreadId: threadId,
                      rootThreadId: threadId,
                      relationshipToParent: "subagent" as const,
                    },
                  }
                : {}),
            },
            runs: id === threadId ? threadRuns : [run()],
            attempts: id === threadId ? threadAttempts : [],
            providerTurns: id === threadId ? threadProviderTurns : [],
          })),
        ),
      getMessagesById: (_thread, ids) =>
        Effect.succeed(
          new Map(
            messages.flatMap((message) =>
              ids.includes(message.id) ? [[message.id, message]] : [],
            ),
          ),
        ),
      streamDomainEvents: Stream.fromQueue(domainEvents),
      dispatch: (_command: OrchestrationV2ServerCommand) =>
        Effect.succeed({ sequence: 1, storedEvents: [] }),
    }),
    Layer.mock(ThreadManagement.ThreadManagementService)({
      sendToThread: (input) =>
        Effect.sync(() => {
          sends.push(input);
          if (!delivered.some((sent) => sent.commandId === input.commandId)) delivered.push(input);
          hooks.onSend();
          return {
            dispatch: { sequence: 1, storedEvents: [] },
            projection,
            run: run(),
            turnItem: null,
            delivery: "queued" as const,
            message: {
              id: input.messageId,
              threadId,
              runId: null,
              nodeId: null,
              role: "user" as const,
              createdBy: "user" as const,
              creationSource: "web" as const,
              text: input.text,
              attachments: [],
              streaming: false,
              createdAt: at,
              updatedAt: at,
            },
          };
        }),
    }),
  );
  const context = yield* Layer.build(Workspaces.layer.pipe(Layer.provide(dependencies)));
  const service = Context.get(context, Workspaces.ThreadWorkspace);
  const changed = yield* Queue.unbounded<ThreadId>();
  yield* Stream.runForEach(service.changes, (id) => Queue.offer(changed, id)).pipe(
    Effect.forkScoped,
  );
  /** The thread's questions as the waiting-items mirror shows them, kept for the follower's check. */
  const mirrored = () =>
    service.waitingItems(threadId).pipe(
      Effect.map(({ items }) => {
        mirror.waiting = items;
        // When each was asked varies per run; the task-numbering test pins it.
        return items
          .filter((item) => item.kind === "question")
          .map(({ since: _since, ...item }) => item);
      }),
    );
  return {
    // The list writes return the saved list here; `writes` keeps what each write reported.
    service: {
      ...service,
      update: (...args: Parameters<typeof service.update>) =>
        service.update(...args).pipe(Effect.map((write) => write.workspace)),
      rewrite: (...args: Parameters<typeof service.rewrite>) =>
        service.rewrite(...args).pipe(Effect.map((write) => write.workspace)),
    },
    writes: service,
    turnMessage,
    sends,
    delivered,
    hooks,
    threadState,
    promptCountReads,
    delegatedChildren,
    mirror,
    mirrored,
    changed,
    messages,
    turnItems,
    threadRuns,
    /** Records the provider accepting `runId`'s turn: an attempt and its provider turn. */
    acceptTurn: (runId: string) => {
      const attemptId = RunAttemptId.make(`${runId}-attempt`);
      threadAttempts.push({ id: attemptId, runId: RunId.make(runId) } as OrchestrationV2RunAttempt);
      threadProviderTurns.push({ runAttemptId: attemptId } as OrchestrationV2ProviderTurn);
    },
    domainEvents,
    fs,
    path,
    config,
    dependencies,
    closeTicket: () => {
      closed = true;
    },
    reopenTicket: () => {
      closed = false;
      staleClosed = true;
    },
    finishLane: () => {
      laneStatus = "completed";
    },
  };
});

it.effect("only permits answering a delivered, unsettled tracked question", () =>
  Effect.gen(function* () {
    const { service } = yield* harness();
    const message = trackedMessage("first");
    yield* service.recordTrackedMessages(threadId, [message], false);
    const send = (id: string, text = "The reconnect handler.") =>
      service.answerAsk({ threadId, id, text, runId: null });
    const refusal = (effect: ReturnType<typeof send>, message: string) =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(effect);
        expect(error.message).toBe(message);
      });
    yield* refusal(send("A9"), "A9 does not exist in this thread.");
    yield* refusal(send("A1"), "A1 has not reached you yet.");
    yield* service.recordTrackedMessages(threadId, [message], true);
    yield* refusal(send("A1", "  "), "Give a nonempty answer.");
    yield* refusal(
      send("A1", "a".repeat(4001)),
      "Keep the answer under 4000 characters, and pass the rest as more.",
    );
    expect((yield* send("A1")).n).toBe(1);
    expect((yield* send("A1", "Both handlers.")).n).toBe(2);
    const close = (action: "close" | "reopen" | "withdraw" | "restore") =>
      service.updateAsk({ threadId, id: "A1", action });
    expect((yield* close("close")).state).toBe("closed");
    yield* refusal(
      send("A1"),
      "The user closed A1. They reopen it if they want more, so do not answer it again.",
    );
    expect((yield* close("reopen")).state).toBe("answered");
    expect((yield* close("withdraw")).state).toBe("withdrawn");
    yield* refusal(send("A1"), "The user withdrew A1.");
    expect((yield* close("restore")).state).toBe("owed");
    expect((yield* send("A1")).n).toBe(3);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("keeps tracking idempotent and preserves a user edit and a sent follow-up", () =>
  Effect.gen(function* () {
    const { service } = yield* harness();
    const message = trackedMessage("first");
    const second = trackedMessage("second");
    yield* service.recordTrackedMessages(threadId, [message, second], false);
    yield* service.updateAsk({ threadId, id: "A1", action: "edit", question: "Which handler?" });
    yield* service.recordTrackedMessages(threadId, [message], true);
    yield* service.answerAsk({ threadId, id: "A1", text: "Reconnect.", runId: null });
    const followUp = {
      ...trackedMessage("follow-up"),
      context: { version: 1 as const, records: [], discussAnswers: ["A1"] },
    };
    yield* service.recordTrackedMessages(threadId, [followUp], true);
    expect((yield* service.get({ threadId })).asks).toMatchObject([
      {
        id: "A1",
        question: "Which handler?",
        state: "owed",
        followUps: [{ messageId: followUp.id }],
      },
      { id: "A2", state: "queued" },
    ]);
    yield* service.answerAsk({ threadId, id: "A1", text: "Both reconnect handlers.", runId: null });
    yield* service.recordTrackedMessages(threadId, [followUp], true);
    expect((yield* service.get({ threadId })).asks?.[0]).toMatchObject({
      state: "answered",
      followUps: [{ messageId: followUp.id }],
    });
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("previews tracked asks and discussions without recording them", () =>
  Effect.gen(function* () {
    const { service } = yield* harness();
    yield* service.recordTrackedMessages(threadId, [trackedMessage("original")], true);
    yield* service.answerAsk({ threadId, id: "A1", text: "Reconnect.", runId: null });
    yield* service.questionAsk({ threadId, questions: [{ prompt: "Which flag?" }] });
    yield* service.questionDraft({
      threadId,
      answers: { Q1: { chosenOptionIds: [], notes: "Use cache-v2." } },
    });
    const ask = trackedMessage("new");
    const discussion = {
      ...trackedMessage("discussion"),
      context: { version: 1 as const, records: [], discussAnswers: ["A1"] },
    };
    const draft = [ask, discussion];
    const before = yield* service.get({ threadId });
    const preview = yield* service.previewTrackedMessages(threadId, draft);
    expect(preview.workspaceRevision).toBe(before.revision);
    expect(preview.asks).toMatchObject([
      { id: "A1", state: "owed", followUps: [{ messageId: discussion.id }] },
      { id: "A2", state: "owed", askedInMessageId: ask.id },
    ]);
    expect(yield* service.previewTrackedMessages(threadId, draft)).toEqual(preview);
    expect(yield* service.get({ threadId })).toEqual(before);

    yield* service.answerAsk({ threadId, id: "A1", text: "Both handlers.", runId: null });
    const revised = yield* service.previewTrackedMessages(threadId, draft);
    expect(revised.workspaceRevision).toBeGreaterThan(preview.workspaceRevision);
    expect(yield* service.recordTrackedMessages(threadId, draft, true)).toEqual(revised.asks);
    expect(yield* service.waitingWork(threadId)).toEqual(revised.waitingWork);
    expect(revised.waitingWork.questions).toMatchObject([
      { id: "Q1", answer: { notes: "Use cache-v2." } },
    ]);
    const sent = yield* service.get({ threadId });
    expect(sent.lastAskRef).toBe(2);
    expect(sent.asks?.[0]?.followUps).toHaveLength(1);
    yield* service.recordTrackedMessages(threadId, draft, true);
    expect(yield* service.get({ threadId })).toEqual(sent);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("keeps an answered ask settled until its queued discussion is delivered", () =>
  Effect.gen(function* () {
    const { service } = yield* harness();
    yield* service.recordTrackedMessages(threadId, [trackedMessage("first")], true);
    yield* service.answerAsk({ threadId, id: "A1", text: "Reconnect.", runId: null });
    const followUp = {
      ...trackedMessage("follow-up"),
      context: { version: 1 as const, records: [], discussAnswers: ["A1"] },
    };
    yield* service.recordTrackedMessages(threadId, [followUp], false);
    const edited = { ...followUp, context: { ...followUp.context, discussAnswers: [] } };
    yield* service.recordTrackedMessages(threadId, [edited], false, true);
    yield* service.recordTrackedMessages(threadId, [edited], true);
    expect((yield* service.get({ threadId })).asks?.[0]).toMatchObject({
      state: "answered",
      followUps: [],
    });
    const nextFollowUp = { ...followUp, id: MessageId.make("next-follow-up") };
    yield* service.recordTrackedMessages(threadId, [nextFollowUp], true);
    expect((yield* service.get({ threadId })).asks?.[0]).toMatchObject({
      state: "owed",
      followUps: [{ messageId: nextFollowUp.id }],
    });
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "refuses duplicate and foreign marks and directs a child to give its result to its lead",
  () =>
    Effect.gen(function* () {
      const { service, messages, delegatedChildren } = yield* harness();
      const message = trackedMessage("sent");
      const guest = { ...trackedMessage("guest"), createdBy: "agent" as const };
      messages.push(message, guest);
      const track = (messageId: MessageId) => service.trackMessage({ threadId, messageId });
      expect((yield* track(message.id)).state).toBe("owed");
      expect((yield* Effect.flip(track(message.id))).message).toBe(
        "That message already has a tracked answer.",
      );
      expect((yield* Effect.flip(track(guest.id))).message).toBe(
        "You can only track an answer to your own message.",
      );
      expect((yield* Effect.flip(track(MessageId.make("missing")))).message).toBe(
        "Message not found.",
      );
      const child = ThreadId.make("child");
      delegatedChildren.add(child);
      expect(
        (yield* Effect.flip(service.trackMessage({ threadId: child, messageId: message.id })))
          .message,
      ).toBe("This agent can't give tracked answers.");
      const attempted = yield* Effect.flip(
        service.answerAsk({
          id: "A1",
          threadId: child,
          text: "The reconnect handler.",
          runId: null,
        }),
      );
      expect(attempted.message).toBe(
        "A1 belongs to your lead's thread. Put the answer in your result; the lead gives it.",
      );
      expect((yield* service.get({ threadId })).asks?.[0]?.state).toBe("owed");
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("ignores sent tracking marks on remotely delegated threads", () =>
  Effect.gen(function* () {
    const { service, messages } = yield* harness({ remotelyDelegated: true });
    const message = trackedMessage("sent");
    messages.push(message);
    expect(
      (yield* Effect.flip(service.trackMessage({ threadId, messageId: message.id }))).message,
    ).toBe("This agent can't give tracked answers.");
    expect(yield* service.recordTrackedMessages(threadId, [message], false)).toEqual([]);
    expect(yield* service.recordTrackedMessages(threadId, [message], true)).toEqual([]);
    expect((yield* service.get({ threadId })).asks ?? []).toEqual([]);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("keeps a queued edit's ref and allocates a new ref after tracking is turned off", () =>
  Effect.gen(function* () {
    const { service } = yield* harness();
    const original = trackedMessage("queued");
    yield* service.recordTrackedMessages(threadId, [original], false);
    const edited = {
      ...original,
      context: {
        version: 1 as const,
        records: [],
        trackedAsk: { question: "When does the counter reset?" },
      },
    };
    const kept = yield* service.recordTrackedMessages(threadId, [edited], false, true);
    expect(kept).toMatchObject([
      { id: "A1", question: "When does the counter reset?", state: "queued" },
    ]);
    const legacyEdit = { ...edited, context: { version: 1 as const, records: [] } };
    expect(yield* service.recordTrackedMessages(threadId, [legacyEdit], false, true)).toMatchObject(
      [{ id: "A1", state: "queued" }],
    );
    const untracked = {
      ...legacyEdit,
      context: { ...legacyEdit.context, clearTrackedAsk: true as const },
    };
    yield* service.recordTrackedMessages(threadId, [untracked], false, true);
    expect((yield* service.get({ threadId })).asks).toEqual([]);
    const trackedAgain = yield* service.recordTrackedMessages(threadId, [edited], false, true);
    expect(trackedAgain).toMatchObject([{ id: "A2", state: "queued" }]);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("pages archived tracked answers with counts from the whole environment", () =>
  Effect.gen(function* () {
    const { service, threadState } = yield* harness();
    yield* service.recordTrackedMessages(
      threadId,
      Array.from({ length: 52 }, (_, index) => trackedMessage(`message-${index}`)),
      true,
    );
    threadState.archivedAt = at;
    const first = yield* service.asksRead({ all: true });
    expect(first.entries).toHaveLength(50);
    expect(first.counts).toEqual({ owed: 52, toRead: 0, closed: 0 });
    expect(first.entries.every((row) => row.archived)).toBe(true);
    const next = yield* service.asksRead({ all: true, cursor: first.cursor! });
    expect(next.entries).toHaveLength(2);
    expect(next.cursor).toBeUndefined();
    expect(new Set([...first.entries, ...next.entries].map((row) => row.ask.id)).size).toBe(52);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("reads turn ages per thread and leaves unknown ones null", () =>
  Effect.gen(function* () {
    const { service, threadState, promptCountReads } = yield* harness();
    const ages = yield* service.userTurnAges({
      threads: [{ threadId, at: ["2026-03-01T10:00:00Z", "not a time", "2026-03-01T11:00:00Z"] }],
    });
    expect(ages).toEqual({ threads: [{ threadId, turns: [2, null, 3] }] });
    expect(promptCountReads).toEqual([["2026-03-01T10:00:00.000Z", "2026-03-01T11:00:00.000Z"]]);

    threadState.deletedAt = at;
    const gone = yield* service.userTurnAges({
      threads: [{ threadId, at: ["2026-03-01T10:00:00Z"] }],
    });
    expect(gone).toEqual({ threads: [{ threadId, turns: [null] }] });
    expect(promptCountReads).toHaveLength(1);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "lets a tracked answer write complete during an All scan and stops the scan on interrupt",
  () =>
    Effect.gen(function* () {
      const { service, hooks } = yield* harness();
      const historyThreads = Array.from({ length: 12 }, (_, index) =>
        ThreadId.make(`history-${index}`),
      );
      for (const id of [...historyThreads, threadId]) {
        yield* service.recordTrackedMessages(
          id,
          [{ ...trackedMessage("question"), threadId: id }],
          true,
        );
      }
      const scanPaused = yield* Deferred.make<void>();
      const continuation = yield* Deferred.make<void>();
      const readThreads: ThreadId[] = [];
      hooks.beforeRead = (id) => {
        if (id === threadId) return Effect.void;
        readThreads.push(id);
        return Deferred.succeed(scanPaused, undefined).pipe(
          Effect.andThen(Deferred.await(continuation)),
        );
      };
      const scan = yield* service.asksRead({ all: true }).pipe(Effect.forkScoped);
      yield* Deferred.await(scanPaused);
      const answer = yield* service.answerAsk({
        threadId,
        id: "A1",
        text: "Reconnect.",
        runId: null,
      });
      expect(answer.n).toBe(1);
      yield* Fiber.interrupt(scan);
      expect(readThreads).toHaveLength(1);
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("keeps a revisioned brief beside legacy notes and rejects stale edits", () =>
  Effect.gen(function* () {
    const { service, threadRuns } = yield* harness();
    threadRuns.push(threadRun("r1", "m1", "completed", { completedAt: at }));
    yield* service.update(
      { threadId, expectedRevision: 0, changes: [], summaryNotes: "Old notes" },
      { by: "user" },
    );
    const loaded = yield* service.get({ threadId, includeBriefSource: true });
    expect(loaded.briefSourceRunId).toBe(RunId.make("r1"));
    const update = {
      threadId,
      expectedRevision: 0,
      sourceRunId: RunId.make("r1"),
      text: "Decision: keep the existing notes.",
    };
    threadRuns.push(
      threadRun("r2", "m2", "completed", {
        ordinal: 2,
        completedAt: DateTime.makeUnsafe("2026-11-05T12:05:00.000Z"),
      }),
    );
    const saved = yield* service.updateBrief(update, { by: "user" });
    expect(saved).toMatchObject({ revision: 1, author: "user", sourceRunId: RunId.make("r1") });
    const stale = yield* service.updateBrief(update, { by: "user" }).pipe(Effect.result);
    expect(stale._tag).toBe("Failure");
    expect(yield* service.get({ threadId })).toMatchObject({
      summaryNotes: "Old notes",
      brief: saved,
      briefHasNewerRun: true,
    });
    const active = threadRun("r3", "m3", "running", { ordinal: 3 });
    threadRuns.push(active);
    const refreshed = yield* service.updateBrief(
      { threadId, expectedRevision: 1, text: "Updated evidence." },
      { by: "agent", threadId },
    );
    expect(refreshed.sourceRunId).toBe(active.id);
    threadRuns[2] = { ...active, status: "completed", completedAt: at };
    expect((yield* service.get({ threadId })).briefHasNewerRun).toBe(false);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("reads and saves other thread content while ticket lookups are held", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    h.threadRuns.push(threadRun("r1", "m1", "completed", { completedAt: at }));
    yield* h.service.update(
      {
        threadId,
        expectedRevision: 0,
        changes: [
          {
            id: "ticket",
            text: "Implement sample",
            state: "handed_off",
            links: [{ type: "ticket", target: "BW-1" }],
          },
        ],
      },
      { by: "user" },
    );
    yield* h.service.artifactWrite({
      threadId,
      expectedRevision: 1,
      id: "report",
      title: "Report",
      format: "markdown",
      content: "Saved report",
    });
    yield* h.service.questionAsk({
      threadId,
      questions: [{ prompt: "Ship it?", options: [choice("yes", "Yes"), choice("no", "No")] }],
    });
    // What a person reads or answers in a thread, none of which may wait for the tracker.
    const readAndDraft = Effect.gen(function* () {
      expect(yield* h.service.get({ threadId })).toMatchObject({
        items: [{ id: "ticket", state: "handed_off" }],
        questions: [{ prompt: "Ship it?" }],
        artifacts: [{ id: "report" }],
      });
      expect((yield* h.service.questionGet({ threadId, id: "Q1" }))?.prompt).toBe("Ship it?");
      expect((yield* h.service.artifactRead({ threadId, id: "report" })).content).toBe(
        "Saved report",
      );
      const drafted = yield* h.service.questionDraft({
        threadId,
        answers: { Q1: { chosenOptionIds: ["yes"], notes: "" } },
      });
      expect(drafted.questions[0]?.answer?.chosenOptionIds).toEqual(["yes"]);
    });
    const listing = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    h.hooks.beforeTicket = () =>
      Deferred.succeed(listing, undefined).pipe(Effect.andThen(Deferred.await(release)));
    const listed = yield* h.service.listRead({ threadId }).pipe(Effect.forkScoped);
    yield* Deferred.await(listing);
    yield* readAndDraft;
    const unsaved = yield* h.service.get({ threadId, includeBriefSource: true, briefOnly: true });
    expect(unsaved.brief).toBeUndefined();
    expect(unsaved.briefSourceRunId).toBe(RunId.make("r1"));
    expect(unsaved.items[0]?.linkStates).toBeUndefined();
    const saved = yield* h.service.updateBrief(
      { threadId, expectedRevision: 0, sourceRunId: RunId.make("r1"), text: "Decision." },
      { by: "user" },
    );

    const writing = yield* Deferred.make<void>();
    h.closeTicket();
    h.hooks.beforeTicket = () =>
      Deferred.succeed(writing, undefined).pipe(Effect.andThen(Deferred.await(release)));
    const write = yield* h.service
      .update(
        {
          threadId,
          expectedRevision: (yield* h.service.get({ threadId })).revision,
          changes: [{ id: "ticket", state: "done" }],
        },
        { by: "user" },
      )
      .pipe(Effect.forkScoped);
    yield* Deferred.await(writing);
    yield* readAndDraft;
    expect(yield* h.service.get({ threadId, briefOnly: true })).toMatchObject({
      brief: saved,
      briefHasNewerRun: false,
    });
    yield* Deferred.succeed(release, undefined);
    expect((yield* Fiber.join(listed))[0]?.items[0]?.linkStates).toMatchObject([
      { state: "closed", title: "Sample ticket" },
    ]);
    expect((yield* Fiber.join(write)).items[0]?.state).toBe("done");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("refuses to finish an item when the list changed while its ticket was looked up", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    const { revision } = yield* linkedList(h);
    const asked = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    h.hooks.beforeTicket = () =>
      Deferred.succeed(asked, undefined).pipe(Effect.andThen(Deferred.await(release)));
    const finish = yield* h.service
      .update(
        { threadId, expectedRevision: revision, changes: [{ id: "waiting", state: "done" }] },
        { by: "user" },
      )
      .pipe(failureOf, Effect.forkScoped);
    yield* Deferred.await(asked);
    yield* h.service.update(
      { threadId, expectedRevision: revision, changes: [{ id: "open", details: "Notes" }] },
      { by: "user" },
    );
    yield* Deferred.succeed(release, undefined);
    expect((yield* Fiber.join(finish)).code).toBe("conflict");
    const { items } = yield* h.service.get({ threadId });
    expect(items.find((item) => item.id === "waiting")?.state).toBe("handed_off");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.live("lists saved items without waiting on a suspended ticket lookup", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    yield* h.service.update(
      {
        threadId,
        expectedRevision: 0,
        changes: [
          {
            id: "ticket",
            text: "Implement sample",
            state: "handed_off",
            links: [{ type: "ticket", target: "BW-1" }],
          },
        ],
      },
      { by: "user" },
    );
    const lookupStarted = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    h.hooks.beforeTicket = () =>
      Deferred.succeed(lookupStarted, undefined).pipe(Effect.andThen(Deferred.await(release)));
    h.closeTicket();
    const write = yield* h.service
      .update(
        { threadId, expectedRevision: 1, changes: [{ id: "ticket", state: "done" }] },
        { by: "user" },
      )
      .pipe(Effect.forkScoped);
    yield* Deferred.await(lookupStarted);
    const saved = yield* h.service.listRead({ threadId, all: true, savedOnly: true }).pipe(
      Effect.timeoutOrElse({
        duration: "10 seconds",
        orElse: () => Effect.die("Waited behind the suspended ticket lookup."),
      }),
    );
    expect(saved[0]).toMatchObject({ revision: 1, items: [{ id: "ticket", state: "handed_off" }] });
    expect(saved[0]?.items[0]?.linkStates).toBeUndefined();
    yield* Deferred.succeed(release, undefined);
    expect((yield* Fiber.join(write)).items[0]?.state).toBe("done");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("requires handed_off while a ticket is open and reads its live state", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    const input = {
      threadId,
      expectedRevision: 0,
      changes: [
        {
          id: "ticket",
          text: "Implement sample",
          state: "done" as const,
          links: [{ type: "ticket" as const, target: "BW-1" }],
        },
      ],
    };
    expect((yield* h.service.update(input, { by: "user" }).pipe(Effect.result))._tag).toBe(
      "Failure",
    );
    yield* h.service.update(
      { ...input, changes: [{ ...input.changes[0]!, state: "handed_off" }] },
      { by: "user" },
    );
    const listed = h.service.listRead({ threadId }).pipe(Effect.map(([entry]) => entry?.items[0]));
    const saved = h.service.get({ threadId }).pipe(Effect.map(({ items }) => items[0]));
    // Nothing was looked up yet, and the workspace does not go and ask.
    expect((yield* saved)?.linkStates).toBeUndefined();
    expect((yield* listed)?.linkStates?.[0]?.state).toBe("open");
    const remembered = [{ target: "BW-1", state: "unknown", label: "Sample ticket" }];
    expect((yield* saved)?.linkStates).toMatchObject(remembered);
    h.closeTicket();
    expect((yield* saved)?.linkStates).toMatchObject(remembered);
    expect(yield* listed).toMatchObject({
      state: "handed_off",
      linkStates: [{ state: "closed", title: "Sample ticket" }],
    });
    const done = yield* h.service.update(
      {
        threadId,
        expectedRevision: 1,
        changes: [{ id: "ticket", state: "done" }],
      },
      { by: "user" },
    );
    expect(done.items[0]?.doneAt).not.toBeNull();
    h.reopenTicket();
    const reopened = yield* h.service.update(
      {
        threadId,
        expectedRevision: done.revision,
        changes: [{ id: "ticket", state: "handed_off" }],
      },
      { by: "user" },
    );
    expect(
      (yield* h.service
        .update(
          {
            threadId,
            expectedRevision: reopened.revision,
            changes: [{ id: "ticket", state: "done" }],
          },
          { by: "user" },
        )
        .pipe(Effect.result))._tag,
    ).toBe("Failure");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("leaves a completed delegated lane handed_off for review", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    const change = {
      id: "lane",
      text: "Review sample",
      state: "done" as const,
      links: [{ type: "thread" as const, target: "lane-thread" }],
    };
    expect(
      (yield* h.service
        .update({ threadId, expectedRevision: 0, changes: [change] }, { by: "user" })
        .pipe(Effect.result))._tag,
    ).toBe("Failure");
    yield* h.service.update(
      {
        threadId,
        expectedRevision: 0,
        changes: [{ ...change, state: "handed_off" }],
      },
      { by: "user" },
    );
    h.finishLane();
    expect((yield* h.service.listRead({ threadId }))[0]?.items[0]).toMatchObject({
      state: "handed_off",
      linkStates: [{ state: "needs_review", label: "completed" }],
    });
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

const linkedList = (h: Effect.Success<ReturnType<typeof harness>>) =>
  Effect.gen(function* () {
    h.closeTicket();
    const written = yield* h.service.update(
      {
        threadId,
        expectedRevision: 0,
        changes: [
          {
            id: "shipped",
            text: "Shipped",
            state: "done",
            links: [{ type: "ticket", target: "BW-1" }],
          },
          {
            id: "waiting",
            text: "Waiting",
            state: "handed_off",
            links: [{ type: "ticket", target: "BW-2" }],
          },
          {
            id: "lane",
            text: "Lane",
            state: "handed_off",
            links: [{ type: "thread", target: "lane-a" }],
          },
          { id: "open", text: "Follow BW-3" },
        ],
      },
      { by: "user" },
    );
    const lookups: string[] = [];
    h.hooks.beforeTicket = (key) => Effect.sync(() => void lookups.push(key));
    h.hooks.beforeRead = (id) =>
      Effect.sync(() => {
        if (id !== threadId) lookups.push(id);
      });
    return { revision: written.revision, lookups };
  });

it.effect("saves question drafts without looking up the list's links", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    const { lookups } = yield* linkedList(h);
    yield* h.service.questionAsk({
      threadId,
      questions: [
        { prompt: "Rotate the staging webhook secret", kind: "task" },
        { prompt: "Database?", options: [choice("pg", "Postgres"), choice("lite", "SQLite")] },
      ],
    });
    const noted = yield* h.service.questionDraft({
      threadId,
      answers: { Q1: { chosenOptionIds: [], notes: "Which vault holds it?" } },
    });
    expect(noted.questions[0]?.answer?.notes).toBe("Which vault holds it?");
    const answered = yield* h.service.questionDraft({
      threadId,
      answers: { Q2: { chosenOptionIds: ["pg"], notes: "" } },
    });
    expect(answered.questions[1]?.answer?.chosenOptionIds).toEqual(["pg"]);
    expect(lookups).toEqual([]);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("checks only the items a list write completes against their live links", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    const { revision, lookups } = yield* linkedList(h);
    const edited = yield* h.service.update(
      { threadId, expectedRevision: revision, changes: [{ id: "open", details: "Notes" }] },
      { by: "user" },
    );
    expect(lookups).toEqual([]);

    const completed = yield* h.service.update(
      { threadId, expectedRevision: edited.revision, changes: [{ id: "waiting", state: "done" }] },
      { by: "user" },
    );
    expect(completed.items.find((item) => item.id === "waiting")?.state).toBe("done");
    expect(lookups).toEqual(["BW-2"]);

    lookups.length = 0;
    const rejected = yield* failureOf(
      h.service.update(
        {
          threadId,
          expectedRevision: completed.revision,
          changes: [{ id: "lane", state: "done" }],
        },
        { by: "user" },
      ),
    );
    expect(rejected.message).toContain("Use handed_off");
    expect(lookups).toEqual(["lane-a"]);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("rewrites open items while retaining history and validates explicit ordering", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    yield* h.service.update(
      {
        threadId,
        expectedRevision: 0,
        changes: [
          { id: "open", text: "Old open" },
          { id: "done", text: "Finished", state: "done" },
          { id: "dropped", text: "Dropped", state: "dropped" },
          { id: "handoff", text: "Delegated", state: "handed_off" },
        ],
      },
      { by: "user" },
    );
    const next = yield* h.service.rewrite(
      {
        threadId,
        expectedRevision: 1,
        items: [{ id: "new", text: "Replacement" }],
      },
      { by: "user" },
    );
    expect(next.items.map((item) => item.id)).toEqual(["done", "dropped", "handoff", "new"]);
    expect(
      (yield* h.service
        .rewrite(
          {
            threadId,
            expectedRevision: 2,
            items: [{ id: "done", text: "Overwrite history" }],
          },
          { by: "user" },
        )
        .pipe(Effect.result))._tag,
    ).toBe("Failure");
    expect(
      (yield* h.service
        .update(
          { threadId, expectedRevision: 2, changes: [], order: ["new", "done"] },
          { by: "user" },
        )
        .pipe(Effect.result))._tag,
    ).toBe("Failure");
    const ordered = yield* h.service.update(
      {
        threadId,
        expectedRevision: 2,
        changes: [],
        order: ["new", "handoff", "dropped", "done"],
      },
      { by: "user" },
    );
    expect(ordered.items.map((item) => item.id)).toEqual(["new", "handoff", "dropped", "done"]);
    expect((yield* h.service.listRead({ threadId }))[0]?.items.map((item) => item.id)).toEqual([
      "new",
      "handoff",
    ]);
    const tree = yield* h.service.update(
      {
        threadId,
        expectedRevision: 3,
        changes: [
          { id: "root", text: "Open root" },
          { id: "finished-child", text: "Finished child", parentId: "root", state: "done" },
          {
            id: "finished-grandchild",
            text: "Finished grandchild",
            parentId: "finished-child",
            state: "dropped",
          },
          { id: "open-grandchild", text: "Open grandchild", parentId: "finished-child" },
        ],
      },
      { by: "user" },
    );
    const rewritten = yield* h.service.rewrite(
      {
        threadId,
        expectedRevision: tree.revision,
        items: [],
      },
      { by: "user" },
    );
    expect(rewritten.items.map((item) => item.id)).toEqual([
      "handoff",
      "dropped",
      "done",
      "finished-child",
      "finished-grandchild",
    ]);
    expect(rewritten.items.find((item) => item.id === "finished-child")).toMatchObject({
      state: "done",
      parentId: null,
    });
    expect(rewritten.items.find((item) => item.id === "finished-grandchild")).toMatchObject({
      state: "dropped",
      parentId: "finished-child",
    });
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("keeps artifact versions and validates three list levels and artifact links", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    yield* h.service.artifactWrite({
      threadId,
      expectedRevision: 0,
      id: "design",
      title: "Design",
      format: "markdown",
      content: "First",
    });
    yield* h.service.artifactWrite({
      threadId,
      expectedRevision: 1,
      id: "design",
      title: "Updated design",
      format: "markdown",
      content: "Second",
    });
    expect(yield* h.service.artifactRead({ threadId, id: "design", version: 1 })).toMatchObject({
      title: "Design",
      content: "First",
      version: 1,
    });
    expect(yield* h.service.artifactRead({ threadId, id: "design" })).toMatchObject({
      title: "Updated design",
      content: "Second",
      version: 2,
    });
    yield* h.service.update(
      {
        threadId,
        expectedRevision: 2,
        changes: [
          { id: "parent", text: "Parent", links: [{ type: "artifact", target: "design" }] },
          { id: "child", text: "Child", parentId: "parent" },
        ],
      },
      { by: "user" },
    );
    const nested = yield* h.service.update(
      {
        threadId,
        expectedRevision: 3,
        changes: [
          { id: "grandchild", text: "Grandchild", parentId: "child" },
          { id: "other", text: "Other root" },
        ],
      },
      { by: "user" },
    );
    for (const change of [
      { text: "Too deep", parentId: "grandchild" },
      { id: "parent", parentId: "grandchild" },
      { id: "parent", parentId: "parent" },
      { id: "child", parentId: "missing" },
      { id: "parent", parentId: "other" },
      { text: "Missing", links: [{ type: "artifact" as const, target: "absent" }] },
    ])
      expect(
        (yield* h.service
          .update(
            { threadId, expectedRevision: nested.revision, changes: [change] },
            { by: "user" },
          )
          .pipe(Effect.result))._tag,
      ).toBe("Failure");
    const moved = yield* h.service.update(
      {
        threadId,
        expectedRevision: nested.revision,
        changes: [{ id: "child", parentId: "other" }],
      },
      { by: "user" },
    );
    expect(moved.items.find((item) => item.id === "grandchild")?.parentId).toBe("child");
    const completed = yield* h.service.update(
      {
        threadId,
        expectedRevision: moved.revision,
        changes: [{ id: "other", state: "done" }],
      },
      { by: "user" },
    );
    const dropped = yield* h.service.update(
      {
        threadId,
        expectedRevision: completed.revision,
        changes: [{ id: "other", state: "dropped" }],
      },
      { by: "user" },
    );
    expect(
      dropped.items
        .filter((item) => ["child", "grandchild"].includes(item.id))
        .map((item) => item.state),
    ).toEqual(["open", "open"]);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "keeps draft answers private, sends selected answers once and carries only unchanged questions",
  () =>
    Effect.gen(function* () {
      const h = yield* harness();
      const question = {
        id: "mode",
        prompt: "Choose mode",
        options: [{ id: "safe", label: "Safe", description: "Checks input" }],
        recommendedOptionIds: ["safe"],
        multiSelect: false,
      };
      const content = `# Plan\n\n\`\`\`weave-question\n${JSON.stringify(question)}\n\`\`\``;
      yield* h.service.artifactWrite({
        threadId,
        expectedRevision: 0,
        id: "plan",
        title: "Plan",
        format: "markdown",
        content,
      });
      yield* h.service.artifactAnswer({
        threadId,
        expectedRevision: 1,
        id: "plan",
        version: 1,
        answers: { mode: { chosenOptionIds: ["safe"], notes: "Private note", submittedAt: null } },
      });
      expect((yield* h.service.artifactRead({ threadId, id: "plan" })).answers).toEqual({});
      expect((yield* h.service.artifactList({ threadId }))[0]?.unansweredQuestions).toBe(1);
      expect(
        (yield* h.service.get({ threadId })).artifacts[0]?.versions[0]?.answers.mode?.notes,
      ).toBe("Private note");
      const submitted = yield* h.service.artifactSubmit({
        threadId,
        expectedRevision: 2,
        id: "plan",
        version: 1,
        questionIds: ["mode"],
      });
      expect(h.sends).toHaveLength(1);
      expect(h.sends[0]?.origin).toEqual({ kind: "user" });
      expect((yield* h.service.artifactList({ threadId }))[0]?.unansweredQuestions).toBe(0);
      expect(h.sends[0]?.context?.records).toEqual([
        expect.objectContaining({
          kind: "artifact-answer",
          artifactId: "plan",
          version: 1,
          question: "Choose mode",
          choice: "Safe",
          note: "Private note",
        }),
      ]);
      expect(
        (yield* h.service.artifactRead({ threadId, id: "plan" })).answers.mode?.submittedAt,
      ).not.toBeNull();
      const retried = yield* h.service.artifactSubmit({
        threadId,
        expectedRevision: submitted.revision,
        id: "plan",
        version: 1,
        questionIds: ["mode"],
      });
      expect(retried.revision).toBe(submitted.revision);
      expect(h.sends).toHaveLength(1);
      const otherThread = ThreadId.make("other-thread");
      yield* h.service.artifactWrite({
        threadId: otherThread,
        expectedRevision: 0,
        id: "plan",
        title: "Plan",
        format: "markdown",
        content,
      });
      yield* h.service.artifactAnswer({
        threadId: otherThread,
        expectedRevision: 1,
        id: "plan",
        version: 1,
        answers: { mode: { chosenOptionIds: ["safe"], notes: "Private note", submittedAt: null } },
      });
      yield* h.service.artifactSubmit({
        threadId: otherThread,
        expectedRevision: 2,
        id: "plan",
        version: 1,
        questionIds: ["mode"],
      });
      expect(h.sends).toHaveLength(2);
      expect(h.sends[1]?.commandId).not.toBe(h.sends[0]?.commandId);
      expect(h.sends[1]?.messageId).not.toBe(h.sends[0]?.messageId);
      const draftAgain = yield* h.service.artifactAnswer({
        threadId,
        expectedRevision: retried.revision,
        id: "plan",
        version: 1,
        answers: { mode: { chosenOptionIds: ["safe"], notes: "Private note", submittedAt: null } },
      });
      const resubmitted = yield* h.service.artifactSubmit({
        threadId,
        expectedRevision: draftAgain.revision,
        id: "plan",
        version: 1,
        questionIds: ["mode"],
      });
      expect(h.sends).toHaveLength(3);
      expect(h.sends[2]?.commandId).not.toBe(h.sends[0]?.commandId);
      const second = yield* h.service.artifactWrite({
        threadId,
        expectedRevision: resubmitted.revision,
        id: "plan",
        title: "Plan",
        format: "markdown",
        content: `More prose\n\n${content}`,
      });
      expect(second.artifacts[0]?.versions[1]?.answers.mode?.submittedAt).not.toBeNull();
      const third = yield* h.service.artifactWrite({
        threadId,
        expectedRevision: second.revision,
        id: "plan",
        title: "Plan",
        format: "markdown",
        content: content.replace("Choose mode", "Choose a new mode"),
      });
      expect(third.artifacts[0]?.versions[2]?.answers).toEqual({});
      const queued = yield* h.service.artifactAnswer({
        threadId,
        expectedRevision: third.revision,
        id: "plan",
        version: 3,
        answers: {
          mode: {
            chosenOptionIds: ["safe"],
            notes: "Only sent notes become public",
            submittedAt: null,
          },
        },
      });
      const record = {
        version: 1 as const,
        kind: "artifact-answer" as const,
        contextId: ComposerContextId.make("queued-answer"),
        label: "Plan",
        artifactId: "plan",
        artifactVersion: 3,
        questionId: "mode",
        answerRevision: queued.revision,
        title: "Plan",
        question: "Choose a new mode",
        choice: "Safe",
        note: "Only sent notes become public",
      };
      expect((yield* h.service.artifactRead({ threadId, id: "plan" })).answers).toEqual({});
      h.messages.push({
        id: MessageId.make("sent-answer"),
        threadId,
        runId: null,
        nodeId: null,
        role: "user",
        origin: { kind: "user" },
        createdBy: "user",
        creationSource: "web",
        text: "Attached answer",
        context: { version: 1, records: [record] },
        attachments: [],
        streaming: false,
        createdAt: at,
        updatedAt: at,
      });
      expect(
        (yield* h.service.artifactRead({ threadId, id: "plan" })).answers.mode?.submittedAt,
      ).toBe(DateTime.formatIso(at));
      const redrafted = yield* h.service.artifactAnswer({
        threadId,
        expectedRevision: queued.revision,
        id: "plan",
        version: 3,
        answers: { mode: { chosenOptionIds: ["safe"], notes: record.note, submittedAt: null } },
      });
      expect(redrafted.artifacts[0]?.versions[2]?.answers.mode?.draftRevision).toBe(
        redrafted.revision,
      );
      expect((yield* h.service.artifactRead({ threadId, id: "plan" })).answers).toEqual({});

      expect((yield* h.service.artifactList({ threadId }))[0]?.unansweredQuestions).toBe(1);
      expect(
        (yield* h.service.artifactRead({ threadId, id: "plan", version: 1 })).answers.mode?.notes,
      ).toBe("Private note");
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

const choice = (id: string, label: string) => ({ id, label });
const openGoal = GroupId.make("00000000-0000-4000-8000-0000000000a1");
const openInitiative = GroupId.make("00000000-0000-4000-8000-0000000000a2");
const closedGoal = GroupId.make("00000000-0000-4000-8000-0000000000a3");
// The harness's groups: what `validateQuestionTarget` accepts. `closedGoal` stands for any group
// it refuses, whether closed, missing, elsewhere or not an initiative or goal.
const openTargets = new Set<string>([openGoal, openInitiative]);

it.effect("tags a question with an open initiative or goal and mirrors the tag", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    const asked = yield* h.service.questionAsk({
      threadId,
      questions: [
        { prompt: "Ship it?", targetGroupId: openGoal },
        { prompt: "Rotate the key", kind: "task", targetGroupId: openInitiative },
        { prompt: "Untagged?" },
      ],
    });
    expect(asked.questions.map((question) => question.targetGroupId)).toEqual([
      openGoal,
      openInitiative,
      undefined,
    ]);
    expect(asked.questions[2]).not.toHaveProperty("targetGroupId");
    expect((yield* h.mirrored()).map((item) => [item.ref, item.targetGroupId])).toEqual([
      ["Q1", openGoal],
      ["Q2", openInitiative],
      ["Q3", undefined],
    ]);
    const refusal = yield* h.service
      .questionAsk({ threadId, questions: [{ prompt: "Closed?", targetGroupId: closedGoal }] })
      .pipe(Effect.flip);
    expect(refusal).toMatchObject({
      code: "invalid",
      message: `${closedGoal} is not an open arc or goal in this environment.`,
    });
    expect((yield* h.service.get({ threadId })).questions).toHaveLength(3);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("keeps a replaced question's tag unless the replacement sets or clears it", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    yield* h.service.questionAsk({
      threadId,
      questions: [
        { prompt: "A?", targetGroupId: openGoal },
        { prompt: "B?", targetGroupId: openGoal },
        { prompt: "C?", targetGroupId: openGoal },
      ],
    });
    const replaced = yield* h.service.questionAsk({
      threadId,
      questions: [
        { prompt: "A again?", replaces: "Q1" },
        { prompt: "B again?", replaces: "Q2", targetGroupId: null },
        { prompt: "C again?", replaces: "Q3", targetGroupId: openInitiative },
      ],
    });
    expect(
      replaced.questions.slice(3).map((question) => [question.id, question.targetGroupId]),
    ).toEqual([
      ["Q4", openGoal],
      ["Q5", undefined],
      ["Q6", openInitiative],
    ]);
    // An inherited tag is kept as stored, even when its group has since closed.
    openTargets.delete(openGoal);
    const kept = yield* h.service
      .questionAsk({ threadId, questions: [{ prompt: "A once more?", replaces: "Q4" }] })
      .pipe(Effect.ensuring(Effect.sync(() => openTargets.add(openGoal))));
    expect(kept.questions.at(-1)?.targetGroupId).toBe(openGoal);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("retags a waiting question and changes nothing else", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    yield* h.service.questionAsk({
      threadId,
      questions: [
        { prompt: "Ship it?", options: [choice("yes", "Yes")] },
        { prompt: "Later?", options: [choice("yes", "Yes")] },
        { prompt: "Done?", options: [choice("yes", "Yes")] },
      ],
    });
    yield* h.service.questionDraft({
      threadId,
      answers: { Q1: { chosenOptionIds: ["yes"], notes: "draft" } },
    });
    yield* h.service.questionUpdate(
      { threadId, id: "Q2", state: "deferred", snooze: { wake: { until: "reopened" } } },
      "user",
    );
    yield* h.service.questionUpdate(
      { threadId, id: "Q3", state: "answered", answer: { chosenOptionIds: ["yes"] } },
      "agent",
    );
    const before = yield* h.service.get({ threadId });
    const sends = h.sends.length;
    const messages = h.messages.length;

    const tagged = yield* h.service.questionUpdate(
      { threadId, id: "Q1", targetGroupId: openGoal },
      "user",
    );
    yield* h.service.questionUpdate({ threadId, id: "Q2", targetGroupId: openInitiative }, "user");
    expect(tagged.questions[0]).toEqual({ ...before.questions[0], targetGroupId: openGoal });
    const after = yield* h.service.get({ threadId });
    expect(after.questions[1]).toEqual({ ...before.questions[1], targetGroupId: openInitiative });
    expect(h.sends).toHaveLength(sends);
    expect(h.messages).toHaveLength(messages);
    expect((yield* h.mirrored()).map((item) => [item.ref, item.state, item.targetGroupId])).toEqual(
      [
        ["Q1", "open", openGoal],
        ["Q2", "deferred", openInitiative],
      ],
    );

    const cleared = yield* h.service.questionUpdate(
      { threadId, id: "Q1", targetGroupId: null },
      "agent",
    );
    expect(cleared.questions[0]).toEqual(before.questions[0]);
    // Setting the tag it already has writes nothing.
    const unchanged = yield* h.service.questionUpdate(
      { threadId, id: "Q2", targetGroupId: openInitiative },
      "user",
    );
    expect(unchanged.revision).toBe(cleared.revision);

    const refused = (id: string, targetGroupId: GroupId | null) =>
      h.service.questionUpdate({ threadId, id, targetGroupId }, "user").pipe(
        Effect.flip,
        Effect.map((error) => [error.code, error.message]),
      );
    expect(yield* refused("Q1", closedGoal)).toEqual([
      "invalid",
      `${closedGoal} is not an open arc or goal in this environment.`,
    ]);
    expect(yield* refused("Q3", openGoal)).toEqual([
      "invalid",
      "Q3 is answered; only an open or deferred question can be retagged.",
    ]);
    expect((yield* refused("Q9", openGoal))[0]).toBe("not_found");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("answers a question whose tagged goal has since closed", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    yield* h.service.questionAsk({
      threadId,
      questions: [{ prompt: "Ship it?", options: [choice("yes", "Yes")], targetGroupId: openGoal }],
    });
    openTargets.delete(openGoal);
    const answered = yield* h.service
      .questionUpdate(
        { threadId, id: "Q1", state: "answered", answer: { chosenOptionIds: ["yes"] } },
        "agent",
      )
      .pipe(Effect.ensuring(Effect.sync(() => openTargets.add(openGoal))));
    expect(answered.questions[0]).toMatchObject({ state: "answered", targetGroupId: openGoal });
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
const failureOf = <A, E, R>(effect: Effect.Effect<A, E, R>) => effect.pipe(Effect.flip);

it.effect("adopts carried records once, recognizes a repeat, and keeps anything else", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    const carried = {
      questions: [
        {
          id: "Q1",
          prompt: "Collapse the interim agent messages?",
          options: [{ ...choice("yes", "Collapse them"), description: "" }],
          recommendedOptionIds: [],
          multiSelect: false,
          state: "open" as const,
          createdAt: "2026-12-01T10:00:00.000Z",
          closedAt: null,
          answer: null,
          answeredBy: null,
          replacedBy: null,
        },
      ],
      items: [],
      artifacts: [],
      summaryNotes: "",
      brief: {
        text: "Decision: keep the keyboard path.",
        author: "agent" as const,
        revision: 2,
        updatedAt: "2026-12-01T10:00:00.000Z",
        sourceThreadId: ThreadId.make("peer-thread"),
        sourceRunId: RunId.make("peer-run"),
        sourceRunAt: "2026-12-01T10:58:00+01:00",
      },
      childPreamble: "",
    };
    expect(yield* h.service.adopt({ threadId, records: carried })).toBe("adopted");
    expect(yield* h.service.adopt({ threadId, records: carried })).toBe("same");
    const other = { ...carried, brief: { ...carried.brief, text: "Old brief" } };
    expect(yield* h.service.adopt({ threadId, records: other })).toBe("different");
    expect(yield* h.service.readBrief(threadId)).toEqual(carried.brief);
    const edited = yield* h.service.updateBrief(
      { threadId, expectedRevision: carried.brief.revision, text: "Keep the keyboard path." },
      { by: "user" },
    );
    expect(edited.sourceThreadId).toBe(carried.brief.sourceThreadId);
    expect(edited.sourceRunId).toBe(carried.brief.sourceRunId);
    h.threadRuns.push(
      threadRun("local", "m1", "completed", {
        completedAt: DateTime.makeUnsafe("2026-12-01T09:58:00.500Z"),
      }),
    );
    expect((yield* h.service.get({ threadId })).briefHasNewerRun).toBe(true);

    // The next question asked here follows the carried ones.
    const asked = yield* h.service.questionAsk({ threadId, questions: [{ prompt: "Ship it?" }] });
    expect(asked.questions.map((question) => [question.id, question.prompt])).toEqual([
      ["Q1", "Collapse the interim agent messages?"],
      ["Q2", "Ship it?"],
    ]);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("refuses carried tasks whose refs repeat or pass the task counter", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    const task = (id: string, ref: string) => ({
      id,
      text: `Task ${id}`,
      state: "open" as const,
      owner: "you" as const,
      createdAt: "2026-12-01T10:00:00.000Z",
      doneAt: null,
      details: "",
      parentId: null,
      links: [],
      ref,
    });
    const carried = (items: ReadonlyArray<ReturnType<typeof task>>, lastTaskRef: number) => ({
      questions: [],
      items,
      artifacts: [],
      summaryNotes: "",
      childPreamble: "",
      lastTaskRef,
    });
    const refusal = (items: ReadonlyArray<ReturnType<typeof task>>, lastTaskRef: number) =>
      h.service.adopt({ threadId, records: carried(items, lastTaskRef) }).pipe(
        Effect.flip,
        Effect.map((error) => error.message),
      );
    expect(yield* refusal([task("a", "T2"), task("b", "T2")], 2)).toBe(
      "Task refs must be unique and numbered T1, T2, ...",
    );
    expect(yield* refusal([task("a", "T02")], 2)).toBe(
      "Task refs must be unique and numbered T1, T2, ...",
    );
    expect(yield* refusal([task("a", "T3")], 2)).toBe(
      "The task counter must count every task ref.",
    );
    expect(yield* refusal([task("T1", "T1")], 1)).toBe("Item IDs must not read as task refs.");
    expect(yield* h.service.adopt({ threadId, records: carried([task("a", "T2")], 2) })).toBe(
      "adopted",
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("lists the calling thread's waiting questions, or all of them, newest twenty", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    const ask = (thread: ThreadId, prompts: ReadonlyArray<string>) =>
      h.service.questionAsk({
        threadId: thread,
        questions: prompts.map((prompt) => ({ prompt, options: [choice("yes", "Yes")] })),
      });
    const listed = (input: { readonly all?: boolean }) =>
      h.service
        .questionList({ threadId, ...input })
        .pipe(Effect.map(({ questions, more }) => [questions.map((q) => q.id), more]));
    yield* ask(threadId, ["Open?", "Deferred?", "Answered?", "Withdrawn?", "Replaced?", "Later?"]);
    yield* ask(ThreadId.make("other-thread"), ["Another thread's question?"]);
    yield* h.service.questionUpdate({ threadId, id: "Q2", state: "deferred" }, "user");
    yield* h.service.questionUpdate(
      { threadId, id: "Q3", state: "answered", answer: { chosenOptionIds: ["yes"] } },
      "agent",
    );
    yield* h.service.questionUpdate({ threadId, id: "Q4", state: "withdrawn" }, "agent");
    yield* h.service.questionAsk({ threadId, questions: [{ prompt: "Again?", replaces: "Q5" }] });

    expect(yield* listed({})).toEqual([["Q1", "Q2", "Q6", "Q7"], 0]);
    expect(yield* listed({ all: true })).toEqual([["Q1", "Q2", "Q3", "Q4", "Q5", "Q6", "Q7"], 0]);
    const { questions } = yield* h.service.questionList({ threadId, all: true });
    expect(questions.map((q) => q.state)).toEqual([
      "open",
      "deferred",
      "answered",
      "withdrawn",
      "replaced",
      "open",
      "open",
    ]);

    yield* ask(
      threadId,
      Array.from({ length: 20 }, (_, index) => `Later ${index}?`),
    );
    const bounded = yield* h.service.questionList({ threadId });
    expect(bounded.questions).toHaveLength(THREAD_QUESTION_LIST_LIMIT);
    expect(bounded.questions.at(-1)?.id).toBe("Q27");
    expect(bounded.more).toBe(4);
    expect((yield* h.service.questionList({ threadId, all: true })).more).toBe(7);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("asks a task with the task answers ahead of the agent's own", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    const asked = yield* h.service.questionAsk({
      threadId,
      questions: [
        { prompt: "Rotate the staging webhook secret", kind: "task" },
        {
          prompt: "Approve the vendor account",
          kind: "task",
          options: [choice("delegate", "Ask finance to do it")],
        },
        { prompt: "Ship behind a flag?" },
      ],
    });
    const task = ["done", "done-but", "wont-do"];
    expect(
      asked.questions.map((question) => [
        question.kind,
        question.options.map((option) => option.id),
      ]),
    ).toEqual([
      ["task", task],
      ["task", [...task, "delegate"]],
      [undefined, []],
    ]);
    // A replacement stays a task, and a task takes one answer.
    const replaced = yield* h.service.questionAsk({
      threadId,
      questions: [
        { prompt: "Rotate the production webhook secret", replaces: "Q1", multiSelect: true },
      ],
    });
    expect(replaced.questions.find((question) => question.id === "Q4")).toMatchObject({
      kind: "task",
      multiSelect: false,
      options: [{ id: "done" }, { id: "done-but" }, { id: "wont-do" }],
    });
    // An agent option may not reuse a task answer's id.
    expect(
      (yield* h.service
        .questionAsk({
          threadId,
          questions: [
            { prompt: "Renew the cert", kind: "task", options: [choice("done", "Done")] },
          ],
        })
        .pipe(Effect.flip)).message,
    ).toContain("must match its options");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("moves questions through their states with ids that are never reused", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    const ask = (prompt: string, replaces?: string) =>
      h.service.questionAsk({
        threadId,
        questions: [
          {
            prompt,
            options: [choice("pg", "Postgres"), choice("lite", "SQLite")],
            ...(replaces === undefined ? {} : { replaces }),
          },
        ],
      });
    const update = (
      id: string,
      state: "open" | "deferred" | "answered" | "withdrawn",
      by: "user" | "agent" = "agent",
      answer?: { chosenOptionIds?: string[]; notes?: string },
    ) =>
      h.service.questionUpdate(
        { threadId, id, state, ...(answer === undefined ? {} : { answer }) },
        by,
      );
    const asked = yield* h.service.questionAsk({
      threadId,
      questions: [
        { prompt: "Which database should the cache use for local development?" },
        { prompt: "Ship behind a flag?" },
      ],
    });
    expect(asked.questions.map((question) => [question.id, question.state])).toEqual([
      ["Q1", "open"],
      ["Q2", "open"],
    ]);
    expect(yield* h.mirrored()).toEqual([
      {
        kind: "question",
        ref: "Q1",
        key: "Q1",
        title: "Which database should the cache use for local development?",
        state: "open",
      },
      { kind: "question", ref: "Q2", key: "Q2", title: "Ship behind a flag?", state: "open" },
    ]);
    yield* update("Q1", "deferred", "user");
    expect((yield* h.mirrored()).map((question) => question.state)).toEqual(["deferred", "open"]);
    expect((yield* h.mirrored())[0]?.userChangedAt).toBeDefined();
    yield* update("Q1", "open", "agent");
    expect((yield* h.mirrored())[0]).not.toHaveProperty("userChangedAt");
    const answered = yield* update("Q2", "answered", "agent", { notes: "Yes, default off" });
    expect(answered.questions[1]).toMatchObject({
      state: "answered",
      answeredBy: "agent",
      answer: { chosenOptionIds: [], notes: "Yes, default off" },
    });
    expect(answered.questions[1]?.closedAt).not.toBeNull();
    yield* update("Q1", "withdrawn", "user");
    // Kept so the agent's next user-message turn hears the user dismissed it.
    expect(yield* h.mirrored()).toEqual([
      {
        kind: "question",
        ref: "Q1",
        key: "Q1",
        title: expect.any(String),
        state: "dismissed",
        settledBy: "user",
        userChangedAt: expect.any(String),
      },
    ]);
    const reopened = yield* update("Q2", "open", "user");
    expect(reopened.questions[1]).toMatchObject({
      state: "open",
      closedAt: null,
      answeredBy: null,
      answer: { notes: "Yes, default off", submittedAt: null },
    });
    yield* ask("Which database?");
    const replaced = yield* ask("Which database, now that SQLite is out?", "Q3");
    expect(replaced.questions.map((question) => [question.id, question.state])).toEqual([
      ["Q1", "withdrawn"],
      ["Q2", "open"],
      ["Q3", "replaced"],
      ["Q4", "open"],
    ]);
    expect(replaced.questions[2]?.replacedBy).toBe("Q4");
    expect((yield* h.mirrored()).map((question) => question.ref)).toEqual(["Q1", "Q2", "Q4"]);

    for (const [attempt, code] of [
      [update("Q1", "withdrawn"), "invalid"],
      [update("Q1", "answered", "agent", { notes: "late" }), "invalid"],
      [update("Q4", "open"), "invalid"],
      [update("Q4", "answered", "agent"), "invalid"],
      [update("Q4", "answered", "agent", { notes: "  " }), "invalid"],
      [update("Q4", "answered", "agent", { chosenOptionIds: ["mysql"] }), "invalid"],
      [update("Q4", "answered", "agent", { chosenOptionIds: ["pg", "lite"] }), "invalid"],
      [update("Q4", "answered", "user", { notes: "Postgres" }), "invalid"],
      [update("Q9", "withdrawn"), "not_found"],
      [ask("Again?", "Q9"), "not_found"],
      [ask("Again?", "Q3"), "invalid"],
      [
        h.service.questionAsk({
          threadId,
          questions: [{ prompt: "Pick", options: [choice("a", "A")], recommendedOptionIds: ["b"] }],
        }),
        "invalid",
      ],
    ] as const)
      expect((yield* failureOf(attempt)).code).toBe(code);
    yield* update("Q4", "deferred", "user");
    expect((yield* failureOf(update("Q4", "deferred", "user"))).code).toBe("invalid");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

const answerRecord = (
  questionId: string,
  answerRevision: number,
  choice = "",
  note = "",
  artifactId: string = THREAD_QUESTIONS_ARTIFACT_ID,
) => ({
  version: 1 as const,
  kind: "artifact-answer" as const,
  contextId: ComposerContextId.make(`answer_${questionId}_${answerRevision}`),
  label: questionId,
  artifactId,
  questionId,
  answerRevision,
  title: questionId,
  artifactVersion: 1,
  question: questionId,
  choice,
  note,
});
const userMessage = (
  id: string,
  records: ReadonlyArray<ReturnType<typeof answerRecord> | WaitingItemContextRecord>,
): OrchestrationV2ConversationMessage => ({
  id: MessageId.make(id),
  threadId,
  runId: null,
  nodeId: null,
  role: "user",
  createdBy: "user",
  creationSource: "web",
  origin: { kind: "user" },
  // Cites every record, as a composer writes it; the provider text skips uncited records.
  text: records.map((record) => formatComposerContextReference(record)).join(" "),
  context: { version: 1, records: [...records] },
  attachments: [],
  streaming: false,
  createdAt: at,
  updatedAt: at,
});
const threadRun = (
  id: string,
  userMessageId: string,
  status: OrchestrationV2Run["status"],
  extra: Partial<OrchestrationV2Run> = {},
): OrchestrationV2Run => ({
  id: RunId.make(id),
  threadId,
  ordinal: 1,
  providerInstanceId: ProviderInstanceId.make("claudeAgent"),
  modelSelection: { instanceId: ProviderInstanceId.make("claudeAgent"), model: "default" },
  providerThreadId: null,
  userMessageId: MessageId.make(userMessageId),
  rootNodeId: null,
  activeAttemptId: null,
  status,
  requestedAt: at,
  startedAt: status === "queued" ? null : at,
  completedAt: null,
  checkpointId: null,
  contextHandoffId: null,
  ...extra,
});

it.effect("finds an answer when the clock was set back after the question", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    yield* TestClock.setTime(DateTime.toEpochMillis(at) + 3_600_000);
    yield* h.service.questionAsk({ threadId, questions: [{ prompt: "Name of the flag?" }] });
    const drafted = yield* h.service.questionDraft({
      threadId,
      answers: { Q1: { chosenOptionIds: [], notes: "cache-v2" } },
    });
    const revision = drafted.questions[0]!.answer!.draftRevision!;
    h.messages.push(userMessage("m1", [answerRecord("Q1", revision, "", "cache-v2")]));
    h.threadRuns.push(threadRun("r1", "m1", "queued"));
    expect((yield* h.service.get({ threadId })).questions[0]).toMatchObject({
      sentInMessageId: "m1",
    });
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("counts an answer a queued message carries as sent until its turn starts", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    yield* h.service.questionAsk({
      threadId,
      questions: [
        { prompt: "Database?", options: [choice("pg", "Postgres"), choice("lite", "SQLite")] },
        { prompt: "Name of the flag?" },
        { prompt: "Release this week?" },
      ],
    });
    const drafted = yield* h.service.questionDraft({
      threadId,
      answers: {
        Q1: { chosenOptionIds: ["pg"], notes: "" },
        Q2: { chosenOptionIds: [], notes: "cache-v2" },
      },
    });
    const revision = drafted.questions[0]!.answer!.draftRevision!;
    const sentState = () =>
      h
        .mirrored()
        .pipe(
          Effect.map((questions) =>
            questions.map((question) => [question.ref, question.sent === true]),
          ),
        );

    h.messages.push(userMessage("m1", [answerRecord("Q1", revision, "Postgres")]));
    h.threadRuns.push(threadRun("r1", "m1", "queued"));
    const queued = yield* h.service.get({ threadId });
    expect(queued.questions[0]).toMatchObject({ state: "open", sentInMessageId: "m1" });
    expect(yield* sentState()).toEqual([
      ["Q1", true],
      ["Q2", false],
      ["Q3", false],
    ]);
    expect(
      (yield* failureOf(
        h.service.questionDraft({ threadId, answers: { Q1: { chosenOptionIds: [], notes: "" } } }),
      )).code,
    ).toBe("invalid");

    // Cancelled before it started: the question waits on the user again, draft intact.
    h.threadRuns[0] = threadRun("r1", "m1", "cancelled", { startedAt: null });
    const cancelled = yield* h.service.get({ threadId });
    expect(cancelled.questions[0]).not.toHaveProperty("sentInMessageId");
    expect(cancelled.questions[0]?.answer?.chosenOptionIds).toEqual(["pg"]);
    expect((yield* sentState())[0]).toEqual(["Q1", false]);

    // Sent again with Q2, then edited in the queue so Q2 no longer rides it.
    h.messages.push(
      userMessage("m2", [
        answerRecord("Q1", revision, "Postgres"),
        answerRecord("Q2", revision, "", "cache-v2"),
      ]),
    );
    h.threadRuns.push(threadRun("r2", "m2", "queued"));
    yield* h.service.get({ threadId });
    expect((yield* sentState()).slice(0, 2)).toEqual([
      ["Q1", true],
      ["Q2", true],
    ]);
    h.messages[1] = userMessage("m2", [answerRecord("Q1", revision, "Postgres")]);
    yield* h.service.get({ threadId });
    expect((yield* sentState()).slice(0, 2)).toEqual([
      ["Q1", true],
      ["Q2", false],
    ]);

    // The provider accepts its turn: the agent received Q1, which closes as answered by the user.
    h.threadRuns[1] = threadRun("r2", "m2", "running");
    h.acceptTurn("r2");
    const received = yield* h.service.get({ threadId });
    expect(received.questions[0]).toMatchObject({
      state: "answered",
      answeredBy: "user",
      sentInMessageId: "m2",
      answer: { chosenOptionIds: ["pg"], submittedAt: expect.any(String) },
    });
    expect((yield* h.mirrored()).map((question) => question.ref)).toEqual(["Q2", "Q3"]);
    const again = yield* h.service.get({ threadId });
    expect(again.questions[0]).toEqual(received.questions[0]);
    const recorded = yield* h.service.questionUpdate(
      { threadId, id: "Q1", state: "answered", answer: { chosenOptionIds: ["lite"] } },
      "agent",
    );
    expect(recorded.questions[0]).toEqual(received.questions[0]);

    // Reopened, the same message no longer carries its new draft revision.
    const reopened = yield* h.service.questionUpdate({ threadId, id: "Q1", state: "open" }, "user");
    expect(reopened.questions[0]).not.toHaveProperty("sentInMessageId");
    expect((yield* h.service.get({ threadId })).questions[0]?.state).toBe("open");
    expect((yield* sentState())[0]).toEqual(["Q1", false]);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("closes an answer only once a provider has accepted the turn carrying it", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    yield* h.service.questionAsk({
      threadId,
      questions: [{ prompt: "Database?", options: [choice("pg", "Postgres")] }],
    });
    const drafted = yield* h.service.questionDraft({
      threadId,
      answers: { Q1: { chosenOptionIds: ["pg"], notes: "" } },
    });
    const revision = drafted.questions[0]!.answer!.draftRevision!;
    const sentState = () =>
      h
        .mirrored()
        .pipe(Effect.map((questions) => questions.map((question) => question.sent === true)));
    h.messages.push(userMessage("m1", [answerRecord("Q1", revision, "Postgres")]));
    h.threadRuns.push(threadRun("r1", "m1", "queued"));
    // The save is refused even before any read has marked the answer sent.
    expect(
      (yield* failureOf(
        h.service.questionDraft({ threadId, answers: { Q1: { chosenOptionIds: [], notes: "" } } }),
      )).code,
    ).toBe("invalid");
    h.threadRuns[0] = threadRun("r1", "m1", "starting", { startedAt: null });
    expect((yield* h.service.get({ threadId })).questions[0]).toMatchObject({
      state: "open",
      sentInMessageId: "m1",
    });
    // The running write lands, with a start time, before the start service calls the adapter.
    h.threadRuns[0] = threadRun("r1", "m1", "running");
    expect((yield* h.service.get({ threadId })).questions[0]).toMatchObject({
      state: "open",
      sentInMessageId: "m1",
    });
    expect(yield* sentState()).toEqual([true]);
    // The adapter refuses the start: no provider turn, so the agent never got the answer.
    h.threadRuns[0] = threadRun("r1", "m1", "failed");
    const refused = yield* h.service.get({ threadId });
    expect(refused.questions[0]).toMatchObject({
      state: "open",
      answer: { chosenOptionIds: ["pg"], submittedAt: null },
    });
    expect(refused.questions[0]).not.toHaveProperty("sentInMessageId");
    expect(yield* sentState()).toEqual([false]);
    // Sent again, and this time the provider accepts the turn.
    h.messages.push(userMessage("m2", [answerRecord("Q1", revision, "Postgres")]));
    h.threadRuns.push(threadRun("r2", "m2", "running"));
    h.acceptTurn("r2");
    const received = yield* h.service.get({ threadId });
    expect(received.questions[0]).toMatchObject({
      state: "answered",
      answeredBy: "user",
      sentInMessageId: "m2",
    });
    expect(yield* h.mirrored()).toEqual([]);
    expect((yield* h.service.get({ threadId })).questions[0]).toEqual(received.questions[0]);
    // Accepted, then failed later: the agent had the answer, so it stays received.
    h.threadRuns[1] = threadRun("r2", "m2", "failed");
    expect((yield* h.service.get({ threadId })).questions[0]).toEqual(received.questions[0]);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "reads a question answered once its turn is accepted, before any other read marks it sent",
  () =>
    Effect.gen(function* () {
      const h = yield* harness();
      yield* h.service.questionAsk({
        threadId,
        questions: [{ prompt: "Database?", options: [choice("pg", "Postgres")] }],
      });
      const drafted = yield* h.service.questionDraft({
        threadId,
        answers: { Q1: { chosenOptionIds: ["pg"], notes: "" } },
      });
      const revision = drafted.questions[0]!.answer!.draftRevision!;
      h.messages.push(userMessage("m1", [answerRecord("Q1", revision, "Postgres")]));
      h.threadRuns.push(threadRun("r1", "m1", "running"));
      h.acceptTurn("r1");
      expect(yield* h.service.questionGet({ threadId, id: "Q1" })).toMatchObject({
        state: "answered",
        answeredBy: "user",
        sentInMessageId: "m1",
      });
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "ignores a queued message edited to carry a different answer under the same revision",
  () =>
    Effect.gen(function* () {
      const h = yield* harness();
      yield* h.service.questionAsk({
        threadId,
        questions: [
          { prompt: "Database?", options: [choice("pg", "Postgres"), choice("lite", "SQLite")] },
        ],
      });
      const drafted = yield* h.service.questionDraft({
        threadId,
        answers: { Q1: { chosenOptionIds: ["pg"], notes: "" } },
      });
      const revision = drafted.questions[0]!.answer!.draftRevision!;
      h.messages.push(userMessage("m1", [answerRecord("Q1", revision, "SQLite")]));
      h.threadRuns.push(threadRun("r1", "m1", "running"));
      const read = yield* h.service.get({ threadId });
      expect(read.questions[0]).toMatchObject({ state: "open", answeredBy: null });
      expect(read.questions[0]).not.toHaveProperty("sentInMessageId");
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("shows a deferred question the user discusses as discussing and still deferred", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    yield* h.service.questionAsk({
      threadId,
      questions: [{ prompt: "Database?", options: [choice("pg", "Postgres")] }],
    });
    yield* h.service.questionUpdate({ threadId, id: "Q1", state: "deferred" }, "user");
    const drafted = yield* h.service.questionDraft({
      threadId,
      answers: { Q1: { chosenOptionIds: [], notes: "Would it survive two writers?" } },
    });
    expect(drafted.questions[0]?.state).toBe("deferred");
    const revision = drafted.questions[0]!.answer!.draftRevision!;
    h.messages.push(
      userMessage("m1", [
        answerRecord(
          "Q1",
          revision,
          "",
          "Would it survive two writers?",
          THREAD_QUESTION_COMMENTS_ARTIFACT_ID,
        ),
      ]),
    );
    h.threadRuns.push(threadRun("r1", "m1", "queued"));
    expect(yield* h.mirrored()).toEqual([
      {
        kind: "question",
        ref: "Q1",
        key: "Q1",
        title: "Database?",
        state: "discussing",
        deferred: true,
        userChangedAt: expect.any(String),
      },
    ]);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("keeps a question waiting and counted when a message only discusses it", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    yield* h.service.questionAsk({
      threadId,
      questions: [{ prompt: "Database?", options: [choice("pg", "Postgres")] }],
    });
    const drafted = yield* h.service.questionDraft({
      threadId,
      answers: { Q1: { chosenOptionIds: ["pg"], notes: "Would it survive two writers?" } },
    });
    const revision = drafted.questions[0]!.answer!.draftRevision!;
    h.messages.push(
      userMessage("m1", [
        answerRecord(
          "Q1",
          revision,
          "",
          "Would it survive two writers?",
          THREAD_QUESTION_COMMENTS_ARTIFACT_ID,
        ),
      ]),
    );
    h.threadRuns.push(threadRun("r1", "m1", "queued"));
    const queued = yield* h.service.get({ threadId });
    expect(queued.questions[0]).not.toHaveProperty("sentInMessageId");
    expect(queued.questions[0]).toMatchObject({
      discussedInMessageId: "m1",
      answer: { notes: "Would it survive two writers?" },
    });
    expect(yield* h.mirrored()).toEqual([
      { kind: "question", ref: "Q1", key: "Q1", title: "Database?", state: "discussing" },
    ]);
    // Running but not yet accepted by a provider: the note stays.
    h.threadRuns[0] = threadRun("r1", "m1", "running");
    expect((yield* h.service.get({ threadId })).questions[0]?.answer?.notes).toBe(
      "Would it survive two writers?",
    );
    // Accepted: the comment has gone, so its note clears; the chosen option stays a draft.
    h.acceptTurn("r1");
    const started = yield* h.service.get({ threadId });
    expect(started.questions[0]).toMatchObject({
      state: "open",
      answeredBy: null,
      discussedInMessageId: "m1",
      answer: { chosenOptionIds: ["pg"], notes: "", submittedAt: null },
    });
    expect((yield* h.service.get({ threadId })).questions[0]).toEqual(started.questions[0]);
    expect(yield* h.mirrored()).toEqual([
      { kind: "question", ref: "Q1", key: "Q1", title: "Database?", state: "discussing" },
    ]);
    // A new draft ends the discussion, and the old comment never restarts it.
    const redrafted = yield* h.service.questionDraft({
      threadId,
      answers: { Q1: { chosenOptionIds: [], notes: "" } },
    });
    expect(redrafted.questions[0]).not.toHaveProperty("discussedInMessageId");
    expect((yield* h.service.get({ threadId })).questions[0]).not.toHaveProperty(
      "discussedInMessageId",
    );
    expect(yield* h.mirrored()).toEqual([
      { kind: "question", ref: "Q1", key: "Q1", title: "Database?", state: "open" },
    ]);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "takes a draft and an answer on a question the agent withdrew, not one the user dismissed",
  () =>
    Effect.gen(function* () {
      const h = yield* harness();
      yield* h.service.questionAsk({
        threadId,
        questions: [{ prompt: "Proxy?" }, { prompt: "Cache?" }],
      });
      yield* h.service.questionUpdate({ threadId, id: "Q1", state: "withdrawn" }, "agent");
      yield* h.service.questionUpdate({ threadId, id: "Q2", state: "withdrawn" }, "user");
      const drafted = yield* h.service.questionDraft({
        threadId,
        answers: { Q1: { chosenOptionIds: [], notes: "We still need it." } },
      });
      expect(drafted.questions[0]).toMatchObject({
        state: "withdrawn",
        answer: { notes: "We still need it." },
      });
      // A draft does not bring it back to what waits on the user.
      expect((yield* h.mirrored()).some((row) => row.key === "Q1" && row.state === "open")).toBe(
        false,
      );
      const dismissed = yield* failureOf(
        h.service.questionDraft({ threadId, answers: { Q2: { chosenOptionIds: [], notes: "x" } } }),
      );
      expect(dismissed.code).toBe("invalid");
      const revision = drafted.questions[0]!.answer!.draftRevision!;
      h.messages.push(userMessage("m1", [answerRecord("Q1", revision, "", "We still need it.")]));
      h.threadRuns.push(threadRun("r1", "m1", "queued"));
      expect((yield* h.service.get({ threadId })).questions[0]).toMatchObject({
        state: "withdrawn",
        sentInMessageId: "m1",
      });
      h.acceptTurn("r1");
      expect((yield* h.service.get({ threadId })).questions[0]).toMatchObject({
        state: "answered",
        answeredBy: "user",
        answer: { notes: "We still need it." },
      });
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("takes a sent Discuss note off only while the draft holds it, and puts it back", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    yield* h.service.questionAsk({
      threadId,
      questions: [{ prompt: "Database?", options: [choice("pg", "Postgres")] }],
    });
    const draft = (notes: string) =>
      h.service.questionDraft({ threadId, answers: { Q1: { chosenOptionIds: ["pg"], notes } } });
    const accept = (id: string, note: string) =>
      h.service.markDiscussed({
        threadId,
        messageId: MessageId.make(id),
        questionIds: ["Q1"],
        taskIds: [],
        notes: [{ questionId: "Q1", note }],
      });
    const answer = () =>
      h.service.get({ threadId }).pipe(Effect.map((w) => w.questions[0]?.answer));
    yield* draft("Would it survive two writers?");
    yield* accept("m1", "Would it survive two writers?");
    expect(yield* answer()).toMatchObject({ chosenOptionIds: ["pg"], notes: "" });
    // Typed on the card between the send and its acceptance: never overwritten.
    yield* draft("Would it survive two writers? And a restore?");
    yield* accept("m2", "Would it survive two writers?");
    expect((yield* answer())?.notes).toBe("Would it survive two writers? And a restore?");
    // A queued edit dropped the reference: the note returns to an empty draft only.
    yield* h.service.restoreDiscussNotes(threadId, [{ questionId: "Q1", note: "Typed earlier." }]);
    expect((yield* answer())?.notes).toBe("Would it survive two writers? And a restore?");
    yield* draft("");
    yield* h.service.restoreDiscussNotes(threadId, [{ questionId: "Q1", note: "Typed earlier." }]);
    expect(yield* answer()).toMatchObject({ chosenOptionIds: ["pg"], notes: "Typed earlier." });
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("keeps a draft note and lists what each Discuss message sent about it", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    yield* h.service.questionAsk({ threadId, questions: [{ prompt: "Proxy?" }] });
    const discuss = (id: string, note: string): OrchestrationV2ConversationMessage =>
      userMessage(id, [
        {
          version: 1,
          kind: "waiting-item",
          contextId: ComposerContextId.make("waiting-item_question-Q1"),
          label: "Q1 · discuss · Proxy?",
          itemKind: "question",
          key: "Q1",
          ref: "Q1",
          title: "Proxy?",
          note,
        },
      ]);
    // The card took its note off when it sent; the user typed the same words again since.
    h.messages.push(discuss("m1", "why do we need the proxy?"));
    h.threadRuns.push(threadRun("r-m1", "m1", "queued"));
    h.acceptTurn("r-m1");
    yield* h.service.questionDraft({
      threadId,
      answers: { Q1: { chosenOptionIds: [], notes: "why do we need the proxy?" } },
    });
    const fetched = yield* h.service.get({ threadId });
    expect(fetched.questions[0]?.answer?.notes).toBe("why do we need the proxy?");
    expect(fetched.sentNotes).toEqual([
      {
        questionId: "Q1",
        messageId: "m1",
        note: "why do we need the proxy?",
        sentAt: expect.any(String),
        delivery: "received",
      },
    ]);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("keeps a comment's note until its turn starts, and drops one edited in the queue", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    yield* h.service.questionAsk({ threadId, questions: [{ prompt: "Flag name?" }] });
    const comment = (id: string, revision: number, note: string) =>
      userMessage(id, [
        answerRecord("Q1", revision, "", note, THREAD_QUESTION_COMMENTS_ARTIFACT_ID),
      ]);
    const drafted = yield* h.service.questionDraft({
      threadId,
      answers: { Q1: { chosenOptionIds: [], notes: "Why not cache-v1?" } },
    });
    const revision = drafted.questions[0]!.answer!.draftRevision!;
    // Cancelled before it started: no discussion, the note is intact.
    h.messages.push(comment("m1", revision, "Why not cache-v1?"));
    h.threadRuns.push(threadRun("r1", "m1", "queued"));
    expect((yield* h.service.get({ threadId })).questions[0]).toMatchObject({
      discussedInMessageId: "m1",
    });
    h.threadRuns[0] = threadRun("r1", "m1", "cancelled", { startedAt: null });
    const cancelled = yield* h.service.get({ threadId });
    expect(cancelled.questions[0]).not.toHaveProperty("discussedInMessageId");
    expect(cancelled.questions[0]?.answer?.notes).toBe("Why not cache-v1?");
    // Sent again, then edited in the queue: it no longer carries the draft, so it discusses nothing.
    h.messages.push(comment("m2", revision, "Why not cache-v1?"));
    h.threadRuns.push(threadRun("r2", "m2", "queued"));
    expect((yield* h.service.get({ threadId })).questions[0]).toMatchObject({
      discussedInMessageId: "m2",
    });
    h.messages[1] = comment("m2", revision, "Why not cache-v1, really?");
    expect((yield* h.service.get({ threadId })).questions[0]).not.toHaveProperty(
      "discussedInMessageId",
    );
    // Accepted, but the queued text no longer matches the note: the note stays.
    h.threadRuns[1] = threadRun("r2", "m2", "running");
    h.acceptTurn("r2");
    const received = yield* h.service.get({ threadId });
    expect(received.questions[0]).not.toHaveProperty("discussedInMessageId");
    expect(received.questions[0]?.answer?.notes).toBe("Why not cache-v1?");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("lets an answer queued after a comment keep its note, in either acceptance order", () =>
  Effect.gen(function* () {
    for (const order of ["comment first", "both at once"] as const) {
      const h = yield* harness();
      yield* h.service.questionAsk({ threadId, questions: [{ prompt: "Flag name?" }] });
      const drafted = yield* h.service.questionDraft({
        threadId,
        answers: { Q1: { chosenOptionIds: [], notes: "cache-v2" } },
      });
      const revision = drafted.questions[0]!.answer!.draftRevision!;
      h.messages.push(
        userMessage("m1", [
          answerRecord("Q1", revision, "", "cache-v2", THREAD_QUESTION_COMMENTS_ARTIFACT_ID),
        ]),
        userMessage("m2", [answerRecord("Q1", revision, "", "cache-v2")]),
      );
      h.threadRuns.push(threadRun("r1", "m1", "queued"), threadRun("r2", "m2", "queued"));
      if (order === "comment first") {
        h.threadRuns[0] = threadRun("r1", "m1", "running");
        h.acceptTurn("r1");
        const sent = yield* h.service.get({ threadId });
        expect(sent.questions[0]).toMatchObject({
          state: "open",
          sentInMessageId: "m2",
          answer: { notes: "cache-v2" },
        });
        expect((yield* h.service.get({ threadId })).questions[0]).toEqual(sent.questions[0]);
      } else h.acceptTurn("r1");
      h.threadRuns[1] = threadRun("r2", "m2", "running");
      h.acceptTurn("r2");
      expect((yield* h.service.get({ threadId })).questions[0], order).toMatchObject({
        state: "answered",
        answeredBy: "user",
        sentInMessageId: "m2",
        answer: { notes: "cache-v2", submittedAt: expect.any(String) },
      });
    }
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("keeps a queued answer sent when the user defers before any scan saw it", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    yield* h.service.questionAsk({ threadId, questions: [{ prompt: "Flag name?" }] });
    const drafted = yield* h.service.questionDraft({
      threadId,
      answers: { Q1: { chosenOptionIds: [], notes: "cache-v2" } },
    });
    const revision = drafted.questions[0]!.answer!.draftRevision!;
    h.messages.push(userMessage("m1", [answerRecord("Q1", revision, "", "cache-v2")]));
    h.threadRuns.push(threadRun("r1", "m1", "queued"));
    const deferred = yield* h.service.questionUpdate(
      { threadId, id: "Q1", state: "deferred" },
      "user",
    );
    expect(deferred.questions[0]).toMatchObject({
      state: "deferred",
      sentInMessageId: "m1",
      answer: { draftRevision: revision },
    });
    h.threadRuns[0] = threadRun("r1", "m1", "running");
    h.acceptTurn("r1");
    expect((yield* h.service.get({ threadId })).questions[0]).toMatchObject({
      state: "answered",
      answeredBy: "user",
      sentInMessageId: "m1",
    });
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("reopens a deferred question whose answer is queued without unsending it", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    yield* h.service.questionAsk({ threadId, questions: [{ prompt: "Flag name?" }] });
    const drafted = yield* h.service.questionDraft({
      threadId,
      answers: { Q1: { chosenOptionIds: [], notes: "cache-v2" } },
    });
    const revision = drafted.questions[0]!.answer!.draftRevision!;
    yield* h.service.questionUpdate({ threadId, id: "Q1", state: "deferred" }, "user");
    h.messages.push(userMessage("m1", [answerRecord("Q1", revision + 1, "", "cache-v2")]));
    h.threadRuns.push(threadRun("r1", "m1", "queued"));
    expect((yield* h.service.get({ threadId })).questions[0]).toMatchObject({
      state: "deferred",
      sentInMessageId: "m1",
    });
    const reopened = yield* h.service.questionUpdate({ threadId, id: "Q1", state: "open" }, "user");
    expect(reopened.questions[0]).toMatchObject({
      state: "open",
      sentInMessageId: "m1",
      answer: { draftRevision: revision + 1 },
    });
    h.threadRuns[0] = threadRun("r1", "m1", "running");
    h.acceptTurn("r1");
    expect((yield* h.service.get({ threadId })).questions[0]).toMatchObject({
      state: "answered",
      answeredBy: "user",
    });
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("keeps the note of a comment deferred before its turn starts", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    yield* h.service.questionAsk({ threadId, questions: [{ prompt: "Flag name?" }] });
    const drafted = yield* h.service.questionDraft({
      threadId,
      answers: { Q1: { chosenOptionIds: [], notes: "Why?" } },
    });
    const revision = drafted.questions[0]!.answer!.draftRevision!;
    h.messages.push(
      userMessage("m1", [
        answerRecord("Q1", revision, "", "Why?", THREAD_QUESTION_COMMENTS_ARTIFACT_ID),
      ]),
    );
    h.threadRuns.push(threadRun("r1", "m1", "queued"));
    expect((yield* h.service.get({ threadId })).questions[0]).toMatchObject({
      discussedInMessageId: "m1",
    });
    const deferred = yield* h.service.questionUpdate(
      { threadId, id: "Q1", state: "deferred" },
      "user",
    );
    expect(deferred.questions[0]).not.toHaveProperty("discussedInMessageId");
    h.threadRuns[0] = threadRun("r1", "m1", "running");
    h.acceptTurn("r1");
    const later = yield* h.service.get({ threadId });
    expect(later.questions[0]).not.toHaveProperty("discussedInMessageId");
    expect(later.questions[0]).toMatchObject({ state: "deferred", answer: { notes: "Why?" } });
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("ends a discussion when the agent replaces the question", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    yield* h.service.questionAsk({ threadId, questions: [{ prompt: "Flag name?" }] });
    const drafted = yield* h.service.questionDraft({
      threadId,
      answers: { Q1: { chosenOptionIds: [], notes: "Why?" } },
    });
    const revision = drafted.questions[0]!.answer!.draftRevision!;
    h.messages.push(
      userMessage("m1", [
        answerRecord("Q1", revision, "", "Why?", THREAD_QUESTION_COMMENTS_ARTIFACT_ID),
      ]),
    );
    h.threadRuns.push(threadRun("r1", "m1", "running"));
    h.acceptTurn("r1");
    expect((yield* h.service.get({ threadId })).questions[0]).toMatchObject({
      discussedInMessageId: "m1",
      answer: { notes: "" },
    });
    const replaced = yield* h.service.questionAsk({
      threadId,
      questions: [{ prompt: "Flag name, given the cache split?", replaces: "Q1" }],
    });
    expect(replaced.questions.map((question) => [question.id, question.state])).toEqual([
      ["Q1", "replaced"],
      ["Q2", "open"],
    ]);
    expect(replaced.questions[0]).not.toHaveProperty("discussedInMessageId");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("discusses a user's answer the agent reopens until the agent acts on it", () =>
  Effect.gen(function* () {
    for (const end of ["replaced", "answered", "withdrawn"] as const) {
      const h = yield* harness();
      yield* h.service.questionAsk({
        threadId,
        questions: [{ prompt: "Database?", options: [choice("pg", "Postgres")] }],
      });
      const drafted = yield* h.service.questionDraft({
        threadId,
        answers: { Q1: { chosenOptionIds: ["pg"], notes: "Does it need a server?" } },
      });
      const revision = drafted.questions[0]!.answer!.draftRevision!;
      h.messages.push(
        userMessage("m1", [answerRecord("Q1", revision, "Postgres", "Does it need a server?")]),
      );
      h.threadRuns.push(threadRun("r1", "m1", "running"));
      h.acceptTurn("r1");
      expect((yield* h.service.get({ threadId })).questions[0]).toMatchObject({
        state: "answered",
        answeredBy: "user",
        sentInMessageId: "m1",
      });
      const reopened = yield* h.service.questionUpdate(
        { threadId, id: "Q1", state: "open" },
        "agent",
      );
      expect(reopened.questions[0]).toMatchObject({
        state: "open",
        discussedInMessageId: "m1",
        answer: { chosenOptionIds: ["pg"], notes: "Does it need a server?", submittedAt: null },
      });
      expect(reopened.questions[0]).not.toHaveProperty("sentInMessageId");
      const later = yield* h.service.get({ threadId });
      expect(later.questions[0]).toEqual(reopened.questions[0]);
      expect(yield* h.mirrored()).toEqual([
        { kind: "question", ref: "Q1", key: "Q1", title: "Database?", state: "discussing" },
      ]);
      const ended =
        end === "replaced"
          ? yield* h.service.questionAsk({
              threadId,
              questions: [{ prompt: "Database, given a server?", replaces: "Q1" }],
            })
          : yield* h.service.questionUpdate(
              {
                threadId,
                id: "Q1",
                state: end,
                ...(end === "answered"
                  ? { answer: { chosenOptionIds: ["pg"], notes: "Postgres with a server" } }
                  : {}),
              },
              "agent",
            );
      expect(ended.questions[0]?.state, end).toBe(end);
      expect(ended.questions[0], end).not.toHaveProperty("discussedInMessageId");
      expect(yield* h.mirrored(), end).not.toContainEqual(expect.objectContaining({ ref: "Q1" }));
    }
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("starts no discussion when the user reopens, or the agent reopens its own record", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    yield* h.service.questionAsk({
      threadId,
      questions: [{ prompt: "Flag name?" }, { prompt: "Cache size?" }, { prompt: "Region?" }],
    });
    const drafted = yield* h.service.questionDraft({
      threadId,
      answers: { Q1: { chosenOptionIds: [], notes: "cache-v2, but why?" } },
    });
    const revision = drafted.questions[0]!.answer!.draftRevision!;
    h.messages.push(userMessage("m1", [answerRecord("Q1", revision, "", "cache-v2, but why?")]));
    h.threadRuns.push(threadRun("r1", "m1", "running"));
    h.acceptTurn("r1");
    yield* h.service.get({ threadId });
    yield* h.service.questionUpdate(
      { threadId, id: "Q2", state: "answered", answer: { chosenOptionIds: [], notes: "64 MB" } },
      "agent",
    );
    yield* h.service.questionUpdate({ threadId, id: "Q3", state: "deferred" }, "user");
    yield* h.service.questionUpdate({ threadId, id: "Q1", state: "open" }, "user");
    yield* h.service.questionUpdate({ threadId, id: "Q2", state: "open" }, "agent");
    const reopened = yield* h.service.questionUpdate(
      { threadId, id: "Q3", state: "open" },
      "agent",
    );
    for (const question of reopened.questions) {
      expect(question.state, question.id).toBe("open");
      expect(question, question.id).not.toHaveProperty("discussedInMessageId");
    }
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("follows messages and runs so a sent answer leaves the count without a read", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    yield* h.service.questionAsk({ threadId, questions: [{ prompt: "Flag name?" }] });
    const drafted = yield* h.service.questionDraft({
      threadId,
      answers: { Q1: { chosenOptionIds: [], notes: "cache-v2" } },
    });
    const revision = drafted.questions[0]!.answer!.draftRevision!;
    yield* h.mirrored();
    yield* Queue.clear(h.changed);
    yield* Effect.forkScoped(h.service.followQuestionDeliveries);
    const message = userMessage("m1", [answerRecord("Q1", revision, "", "cache-v2")]);
    h.messages.push(message);
    h.threadRuns.push(threadRun("r1", "m1", "queued"));
    yield* Queue.offer(h.domainEvents, {
      type: "run.updated",
      threadId,
      payload: h.threadRuns[0],
    } as unknown as OrchestrationV2DomainEvent);
    yield* Queue.offer(h.domainEvents, {
      type: "message.updated",
      threadId,
      payload: message,
    } as unknown as OrchestrationV2DomainEvent);
    yield* Queue.take(h.changed);
    expect(yield* h.mirrored()).toEqual([
      { kind: "question", ref: "Q1", key: "Q1", title: "Flag name?", state: "open", sent: true },
    ]);
    h.threadRuns[0] = threadRun("r1", "m1", "cancelled", { startedAt: null });
    yield* Queue.offer(h.domainEvents, {
      type: "run.updated",
      threadId,
      payload: h.threadRuns[0],
    } as unknown as OrchestrationV2DomainEvent);
    yield* Queue.take(h.changed);
    expect(yield* h.mirrored()).toEqual([
      {
        kind: "question",
        ref: "Q1",
        key: "Q1",
        title: "Flag name?",
        state: "open",
        drafted: true,
      },
    ]);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("follows a provider accepting a turn when nothing else reports it", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    yield* h.service.questionAsk({ threadId, questions: [{ prompt: "Flag name?" }] });
    const drafted = yield* h.service.questionDraft({
      threadId,
      answers: { Q1: { chosenOptionIds: [], notes: "cache-v2" } },
    });
    const revision = drafted.questions[0]!.answer!.draftRevision!;
    yield* h.mirrored();
    yield* Queue.clear(h.changed);
    yield* Effect.forkScoped(h.service.followQuestionDeliveries);
    const message = userMessage("m1", [answerRecord("Q1", revision, "", "cache-v2")]);
    h.messages.push(message);
    h.threadRuns.push(threadRun("r1", "m1", "running"));
    yield* Queue.offer(h.domainEvents, {
      type: "message.updated",
      threadId,
      payload: message,
    } as unknown as OrchestrationV2DomainEvent);
    yield* Queue.take(h.changed);
    expect(yield* h.mirrored()).toEqual([
      { kind: "question", ref: "Q1", key: "Q1", title: "Flag name?", state: "open", sent: true },
    ]);
    h.acceptTurn("r1");
    yield* Queue.offer(h.domainEvents, {
      type: "provider-turn.updated",
      threadId,
      payload: {},
    } as unknown as OrchestrationV2DomainEvent);
    yield* Queue.take(h.changed);
    expect(yield* h.mirrored()).toEqual([]);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("follows a sent answer's turn while more than 30 other items wait in the thread", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    yield* h.service.questionAsk({ threadId, questions: [{ prompt: "Flag name?" }] });
    const drafted = yield* h.service.questionDraft({
      threadId,
      answers: { Q1: { chosenOptionIds: [], notes: "cache-v2" } },
    });
    const revision = drafted.questions[0]!.answer!.draftRevision!;
    h.messages.push(userMessage("m1", [answerRecord("Q1", revision, "", "cache-v2")]));
    h.threadRuns.push(threadRun("r1", "m1", "running"));
    const sent = yield* h.mirrored();
    expect(sent).toMatchObject([{ ref: "Q1", sent: true }]);
    // The thread's stored mirror, as the orchestrator keeps it with 31 tasks waiting.
    h.mirror.waiting = waitingMirror([
      ...Array.from({ length: 31 }, (_, index) => ({
        kind: "task" as const,
        ref: `T${index + 1}`,
        key: `task-${index + 1}`,
        title: `Task ${index + 1}`,
        state: "open" as const,
      })),
      ...sent,
    ]).waiting;
    yield* Queue.clear(h.changed);
    yield* Effect.forkScoped(h.service.followQuestionDeliveries);
    h.acceptTurn("r1");
    yield* Queue.offer(h.domainEvents, {
      type: "provider-turn.updated",
      threadId,
      payload: {},
    } as unknown as OrchestrationV2DomainEvent);
    // The provider accepted the turn, so the answer closes and leaves the mirror.
    yield* Queue.take(h.changed);
    expect((yield* h.service.get({ threadId })).questions[0]?.state).toBe("answered");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect.each([
  ["Q1", "Actually, q1 should be administrators only."],
  ["Q2", "Sorry, I meant administrators only for Q1."],
  ["Q1", "Correction to Q1: Include auditors too."],
  ["Q2", "Actually, allow administrators and auditors."],
] as const)(
  "preserves a submitted answer when recording a sourced correction through %j",
  ([id, laterText]) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(at) + 60_000);
      const h = yield* harness();
      yield* h.service.questionAsk({
        threadId,
        questions: [{ prompt: "Who can export?", options: [choice("everyone", "Everyone")] }],
      });
      const input = {
        threadId,
        id: "Q1",
        state: "answered" as const,
        correctionText: "Only administrators can export.",
        answer: { notes: "Restrict export to administrators." },
      };
      expect(yield* h.service.questionUpdate(input, "agent").pipe(Effect.result)).toMatchObject({
        _tag: "Failure",
      });
      const drafted = yield* h.service.questionDraft({
        threadId,
        answers: { Q1: { chosenOptionIds: ["everyone"], notes: "" } },
      });
      const revision = drafted.questions[0]!.answer!.draftRevision!;
      h.messages.push(userMessage("original", [answerRecord("Q1", revision, "Everyone", "")]));
      h.threadRuns.push(threadRun("original-run", "original", "running"));
      h.acceptTurn("original-run");
      const original = yield* h.service.questionGet({ threadId, id: "Q1" });
      expect(original).toMatchObject({ state: "answered", answeredBy: "user" });
      const source = {
        ...userMessage("correction", []),
        text: input.correctionText,
        createdAt: DateTime.add(at, { milliseconds: 1 }),
      };
      h.messages.push(source);
      h.turnMessage.current = source.id;

      h.turnMessage.correctionRefusal = "multiple";
      expect(yield* h.service.questionUpdate(input, "agent").pipe(Effect.result)).toMatchObject({
        _tag: "Failure",
        failure: { message: expect.stringContaining("more than one user message") },
      });
      h.turnMessage.correctionRefusal = null;
      expect(
        yield* h.service
          .questionUpdate({ ...input, correctionText: "An older message" }, "agent")
          .pipe(Effect.result),
      ).toMatchObject({
        _tag: "Failure",
      });
      const corrected = yield* h.service.questionUpdate(input, "agent");
      expect(corrected.questions).toEqual([
        { ...original, state: "replaced", replacedBy: "Q2" },
        expect.objectContaining({
          id: "Q2",
          state: "answered",
          answeredBy: "agent",
          settledFromMessageId: source.id,
          answer: expect.objectContaining(input.answer),
        }),
      ]);
      expect((yield* h.service.questionUpdate(input, "agent")).revision).toBe(corrected.revision);
      for (const [index, text] of [
        "Correction to Q99: Include auditors.",
        "Change Q99 to administrators only.",
        "Actually, for Q1 and Q99 only administrators can export.",
        "Q1 should replace Q1.",
        "Q1: yes.",
        "Okay for Q1.",
        "Q1",
        "   ",
      ].entries()) {
        const unrelated = { ...userMessage(`unrelated-correction-${index}`, []), text };
        h.messages.push(unrelated);
        h.turnMessage.current = unrelated.id;
        expect(
          yield* h.service
            .questionUpdate({ ...input, id: "Q2", correctionText: text }, "agent")
            .pipe(Effect.result),
        ).toMatchObject({ _tag: "Failure" });
      }
      h.messages.push(userMessage("intervening", []));
      const later = {
        ...userMessage("later-correction", []),
        text: laterText,
        createdAt: DateTime.add(at, { milliseconds: 2 }),
      };
      h.messages.push(later);
      h.turnMessage.current = later.id;
      const latestInput = {
        ...input,
        correctionText: later.text,
        answer: { notes: "Administrators and auditors." },
      };
      expect(
        yield* h.service
          .questionUpdate({ ...latestInput, correctionText: `${later.text} Please.` }, "agent")
          .pipe(Effect.result),
      ).toMatchObject({ _tag: "Failure" });
      expect(
        yield* h.service.questionUpdate(latestInput, "user").pipe(Effect.result),
      ).toMatchObject({
        _tag: "Failure",
      });
      const historyIndex = h.messages.indexOf(source);
      for (const historicalSource of [
        { ...source, threadId: ThreadId.make("other-correction-thread") },
        { ...source, role: "assistant" as const },
        { ...source, createdAt: DateTime.add(at, { milliseconds: -1 }) },
      ]) {
        h.messages[historyIndex] = historicalSource;
        expect(
          yield* h.service.questionUpdate({ ...latestInput, id }, "agent").pipe(Effect.result),
        ).toMatchObject({
          _tag: "Failure",
          failure: {
            code: "invalid",
            message: expect.stringContaining(
              "The submitted answer's source is unavailable or out of order.",
            ),
          },
        });
      }
      h.messages[historyIndex] = source;
      const latest = yield* h.service.questionUpdate({ ...latestInput, id }, "agent");
      expect(latest.correction).toEqual({ id: "Q3", replaced: "Q2" });
      for (const id of /\bQ1\b/i.test(laterText) ? ["Q1", "Q2", "Q3"] : ["Q2", "Q3"]) {
        const retry = yield* h.service.questionUpdate({ ...latestInput, id }, "agent");
        expect(retry.revision).toBe(latest.revision);
        expect(retry.correction).toEqual(latest.correction);
      }
      for (const answer of [
        { notes: "Allow everyone." },
        { ...latestInput.answer, chosenOptionIds: ["everyone"] },
      ]) {
        expect(
          yield* h.service
            .questionUpdate({ ...latestInput, id: "Q2", answer }, "agent")
            .pipe(Effect.result),
        ).toMatchObject({ _tag: "Failure" });
      }
      expect(latest.questions).toMatchObject([
        { id: "Q1", state: "replaced", answeredBy: "user", replacedBy: "Q2" },
        { id: "Q2", state: "replaced", settledFromMessageId: source.id, replacedBy: "Q3" },
        { id: "Q3", state: "answered", settledFromMessageId: later.id },
      ]);

      const repeated = { ...later, id: MessageId.make("repeated-correction") };
      h.messages.push(repeated);
      h.turnMessage.current = repeated.id;
      expect(
        yield* h.service.questionUpdate({ ...latestInput, id: "Q2" }, "agent").pipe(Effect.result),
      ).toMatchObject({ _tag: "Failure" });
      h.turnMessage.current = later.id;

      for (const id of ["Q1", "Q2", "Q3"]) {
        expect(
          yield* h.service
            .questionUpdate({ threadId, id, state: "open" }, "agent")
            .pipe(Effect.result),
        ).toMatchObject({
          _tag: "Failure",
        });
      }
      const reopened = yield* h.service.questionUpdate(
        { threadId, id: "Q3", state: "open" },
        "user",
      );
      expect(reopened.questions.slice(2)).toEqual([
        { ...latest.questions[2], state: "replaced", replacedBy: "Q4" },
        expect.objectContaining({
          id: "Q4",
          prompt: "Who can export?",
          options: latest.questions[2]?.options,
          state: "open",
          answeredBy: null,
          closedAt: null,
          answer: null,
        }),
      ]);
      expect(reopened.questions[3]).not.toHaveProperty("settledFromMessageId");
      expect(reopened.questions[3]).not.toHaveProperty("sentInMessageId");
      expect(
        yield* h.service
          .questionUpdate({ threadId, id: "Q3", state: "open" }, "user")
          .pipe(Effect.result),
      ).toMatchObject({ _tag: "Failure" });

      expect(
        yield* h.service.questionUpdate(latestInput, "agent").pipe(Effect.result),
      ).toMatchObject({ _tag: "Failure" });

      const redrafted = yield* h.service.questionDraft({
        threadId,
        answers: { Q4: { chosenOptionIds: ["everyone"], notes: "" } },
      });
      const newRevision = redrafted.questions[3]!.answer!.draftRevision!;
      h.messages.push({
        ...userMessage("resubmit", [answerRecord("Q4", newRevision, "Everyone", "")]),
        createdAt: DateTime.add(at, { milliseconds: 3 }),
      });
      h.threadRuns.push(threadRun("resubmit-run", "resubmit", "running"));
      h.acceptTurn("resubmit-run");
      expect(yield* h.service.questionGet({ threadId, id: "Q4" })).toMatchObject({
        state: "answered",
        answeredBy: "user",
        sentInMessageId: "resubmit",
      });
      const afterResubmit = {
        ...userMessage("after-resubmit", []),
        text: laterText,
        createdAt: DateTime.add(at, { milliseconds: 4 }),
      };
      h.messages.push(afterResubmit);
      h.turnMessage.current = afterResubmit.id;
      expect(
        yield* h.service.questionUpdate({ ...latestInput, id: "Q3" }, "agent").pipe(Effect.result),
      ).toMatchObject({ _tag: "Failure" });
      const final = yield* h.service.questionUpdate(
        { ...latestInput, id: id === "Q1" ? "Q1" : "Q4" },
        "agent",
      );
      expect(final.correction).toEqual({ id: "Q5", replaced: "Q4" });
      expect(final.questions.slice(2)).toMatchObject([
        { id: "Q3", replacedBy: "Q4" },
        { id: "Q4", replacedBy: "Q5", sentInMessageId: "resubmit" },
        { id: "Q5", settledFromMessageId: afterResubmit.id },
      ]);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect.each(["context link", "reused source", "task card"] as const)(
  "refuses a correction from a %s",
  (scenario) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(at) + 60_000);
      const h = yield* harness();
      yield* h.service.questionAsk({
        threadId,
        questions: [
          { prompt: "Who can export?", options: [choice("everyone", "Everyone")] },
          { prompt: "Who can print?", options: [choice("everyone", "Everyone")] },
          { prompt: "Review the report", kind: "task" },
        ],
      });
      const drafted = yield* h.service.questionDraft({
        threadId,
        answers: {
          Q1: { chosenOptionIds: ["everyone"], notes: "" },
          Q2: { chosenOptionIds: ["everyone"], notes: "" },
          Q3: { chosenOptionIds: ["wont-do"], notes: "" },
        },
      });
      const records = drafted.questions.map((card, index) =>
        answerRecord(
          card.id,
          card.answer!.draftRevision!,
          index === 2 ? "Won't do" : "Everyone",
          "",
        ),
      );
      h.messages.push(userMessage("original-answers", records));
      h.threadRuns.push(threadRun("original-answers-run", "original-answers", "running"));
      h.acceptTurn("original-answers-run");
      for (const id of ["Q1", "Q2", "Q3"]) {
        expect(yield* h.service.questionGet({ threadId, id })).toMatchObject({
          state: "answered",
          answeredBy: "user",
        });
      }

      const artifact = { ...records[0]!, label: "Only administrators can export" };
      const source = {
        ...userMessage("source", scenario === "context link" ? [artifact] : []),
        createdAt: DateTime.add(at, { milliseconds: 1 }),
        ...(scenario === "context link"
          ? {}
          : {
              text:
                scenario === "task card"
                  ? "The report review is complete."
                  : "Only administrators should be able to export or print.",
            }),
      };
      h.messages.push(source);
      h.turnMessage.current = source.id;
      const correct = (id: string, text = source.text) =>
        h.service.questionUpdate(
          {
            threadId,
            id,
            state: "answered",
            correctionText: text,
            answer: {
              notes:
                scenario === "task card"
                  ? "The review is complete."
                  : "Restrict access to administrators.",
              ...(scenario === "task card" ? { chosenOptionIds: ["done"] } : {}),
            },
          },
          "agent",
        );
      if (scenario === "context link") {
        expect((yield* correct("Q1").pipe(Effect.flip)).message).toContain("no changed answer");
        const text = `Limit export to administrators. ${source.text}`;
        h.messages[1] = { ...source, text };
        const corrected = yield* correct("Q1", text);
        expect(corrected.questions.at(-1)).toMatchObject({
          settledFromMessageId: source.id,
          correctionSourceHasAttachments: true,
        });
        expect(corrected.correction).toMatchObject({ sourceHasAttachments: true });
      } else if (scenario === "reused source") {
        yield* correct("Q1");
        expect((yield* correct("Q2").pipe(Effect.flip)).message).toContain(
          "already recorded on another card",
        );
      } else {
        expect((yield* correct("Q3").pipe(Effect.flip)).message).toContain(
          "change or reopen the task on its card",
        );
      }
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("names the user message an agent recorded an answer from, and only that one", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    yield* h.service.questionAsk({
      threadId,
      questions: [
        { prompt: "Which team owns the staging alerts channel?" },
        { prompt: "Database?", options: [choice("pg", "Postgres")] },
        { prompt: "Ship behind a flag?" },
      ],
    });
    const record = (id: string, notes: string) =>
      h.service.questionUpdate({ threadId, id, state: "answered", answer: { notes } }, "agent");
    // Answered in prose: the agent records it in the turn the user's message started, the one
    // user message since the question was asked.
    h.turnMessage.current = MessageId.make("m-prose");
    const recorded = yield* record("Q1", "Platform owns it");
    expect(recorded.questions[0]).toMatchObject({
      state: "answered",
      answeredBy: "agent",
      settledFromMessageId: "m-prose",
    });
    expect(h.turnMessage.anchors).toEqual([recorded.questions[0]!.createdAt]);
    // The user answered, then sent another message, and the agent records the answer in that
    // later turn: two user messages since the question, so it names neither.
    h.turnMessage.current = MessageId.make("m-unrelated");
    h.turnMessage.sole = false;
    expect((yield* record("Q3", "Later")).questions[2]).toMatchObject({
      state: "answered",
      answeredBy: "agent",
    });
    expect((yield* h.service.get({ threadId })).questions[2]).not.toHaveProperty(
      "settledFromMessageId",
    );
    yield* h.service.questionUpdate({ threadId, id: "Q3", state: "open" }, "agent");
    h.turnMessage.sole = true;
    // Reopened, the answer goes and so does the message it came from.
    const reopened = yield* h.service.questionUpdate(
      { threadId, id: "Q1", state: "open" },
      "agent",
    );
    expect(reopened.questions[0]).not.toHaveProperty("settledFromMessageId");
    // A turn no user message started names none.
    h.turnMessage.current = null;
    expect((yield* record("Q3", "Yes")).questions[2]).not.toHaveProperty("settledFromMessageId");
    // The user's own answer through the card already names the message that carried it.
    const drafted = yield* h.service.questionDraft({
      threadId,
      answers: { Q2: { chosenOptionIds: ["pg"], notes: "" } },
    });
    const revision = drafted.questions[1]!.answer!.draftRevision!;
    h.messages.push(userMessage("m1", [answerRecord("Q2", revision, "Postgres")]));
    h.threadRuns.push(threadRun("r1", "m1", "running"));
    h.acceptTurn("r1");
    h.turnMessage.current = MessageId.make("m1");
    const after = (yield* record("Q2", "Postgres")).questions[1];
    expect(after).toMatchObject({ answeredBy: "user", sentInMessageId: "m1" });
    expect(after).not.toHaveProperty("settledFromMessageId");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("numbers the user's tasks once and lists them with questions as waiting items", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    const created = yield* h.service.update(
      {
        threadId,
        expectedRevision: 0,
        changes: [
          { text: "Rotate the staging webhook secret", owner: "you" },
          { text: "Write the migration", owner: "agent" },
          { text: "Approve the vendor account", owner: "you" },
        ],
      },
      { by: "user" },
    );
    expect(created.items.map((item) => item.ref)).toEqual(["T1", undefined, "T2"]);
    const [rotate, migrate, approve] = created.items;
    // Edits keep a task's number, a finished task keeps its number, and a new task takes the next.
    const edited = yield* h.service.update(
      {
        threadId,
        expectedRevision: created.revision,
        changes: [
          { id: rotate!.id, text: "Rotate the staging webhook secret today" },
          { id: approve!.id, state: "done" },
          { id: migrate!.id, owner: "you" },
        ],
      },
      { by: "user" },
    );
    expect(edited.items.map((item) => item.ref)).toEqual(["T1", "T3", "T2"]);
    yield* h.service.questionAsk({ threadId, questions: [{ prompt: "Ship it?" }] });
    const askedAt = (yield* h.service.get({ threadId })).questions[0]!.createdAt;
    expect((yield* h.service.waitingItems(threadId)).items).toEqual([
      { kind: "question", ref: "Q1", key: "Q1", title: "Ship it?", state: "open", since: askedAt },
      {
        kind: "task",
        ref: "T1",
        key: rotate!.id,
        title: "Rotate the staging webhook secret today",
        state: "open",
        since: rotate!.createdAt,
      },
      {
        kind: "task",
        ref: "T3",
        key: migrate!.id,
        title: "Write the migration",
        state: "open",
        since: migrate!.createdAt,
      },
    ]);
    expect(yield* h.service.waitingThreads).toEqual([threadId]);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("keeps agent checklist history read-only for agent list updates", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    const saved = yield* h.service.update(
      {
        threadId,
        expectedRevision: 0,
        changes: [{ id: "legacy", text: "Check navigation", owner: "agent" }],
      },
      { by: "user" },
    );
    const agent = { by: "agent", threadId } as const;
    for (const changes of [
      [{ text: "Release gate" }],
      [{ id: "legacy", state: "done" as const }],
    ]) {
      const error = yield* h.service
        .update({ threadId, expectedRevision: saved.revision, changes }, agent)
        .pipe(Effect.flip);
      expect(error.message).toContain("goals");
    }
    const handoff = yield* h.service.update(
      {
        threadId,
        expectedRevision: saved.revision,
        changes: [],
        childPreamble: "Use the test fixture.",
      },
      agent,
    );
    expect(handoff.childPreamble).toBe("Use the test fixture.");
    expect(handoff.items).toEqual(saved.items);
    expect((yield* h.service.listRead({ threadId, all: true }))[0]?.items).toMatchObject(
      saved.items,
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "closes a user task for the agent only from the user's message, and keeps it listed",
  () =>
    Effect.gen(function* () {
      const h = yield* harness();
      const agent = { by: "agent", threadId } as const;
      const created = yield* h.service.update(
        {
          threadId,
          expectedRevision: 0,
          changes: [
            { id: "rotate", text: "Rotate the staging webhook secret", owner: "you" },
            { id: "approve", text: "Approve the vendor account", owner: "you" },
          ],
        },
        { by: "user" },
      );
      const refused = (
        changes: ReadonlyArray<Parameters<typeof h.service.update>[0]["changes"][number]>,
        actor: Parameters<typeof h.service.update>[1] = agent,
      ) =>
        h.service.update({ threadId, expectedRevision: created.revision, changes }, actor).pipe(
          Effect.flip,
          Effect.map((error) => error.message),
        );
      expect(yield* refused([{ id: "rotate", state: "done" }])).toBe(
        "Only the user marks their task done; record it from their message with settledFromUser.",
      );
      expect(yield* refused([{ id: "rotate", state: "done", settledFromUser: true }])).toBe(
        "Only the user's message in this turn can settle this.",
      );
      expect(yield* refused([{ id: "approve", state: "dropped" }])).toBe(
        "Dropping the user's task needs a note saying why.",
      );
      expect(
        yield* h.service
          .rewrite(
            {
              threadId,
              expectedRevision: created.revision,
              // Keeps T1 whole and leaves T2 out.
              items: [{ id: "rotate", text: "Rotate the staging webhook secret", owner: "you" }],
            },
            agent,
          )
          .pipe(
            Effect.flip,
            Effect.map((error) => error.message),
          ),
      ).toContain("An open user task leaves the user's list only when closed");
      const message = MessageId.make("message-user");
      // The agent's own thread is in a turn the user's message started.
      h.turnMessage.current = message;
      const settled = yield* h.service.update(
        {
          threadId,
          expectedRevision: created.revision,
          changes: [
            // A task's ref names it as well as its id.
            { id: "T1", state: "done", settledFromUser: true, note: "done, rotated it" },
            { id: "approve", state: "dropped", note: "The vendor closed the account" },
          ],
        },
        { by: "agent", threadId },
      );
      expect(settled.items).toMatchObject([
        {
          id: "rotate",
          ref: "T1",
          state: "done",
          settledBy: "agent",
          settledFromMessageId: message,
        },
        { ref: "T2", state: "dropped", settledBy: "agent", note: "The vendor closed the account" },
      ]);
      // The relayed message is checked against the user messages since T1 was filed.
      expect(h.turnMessage.anchors).toEqual([created.items[0]!.createdAt]);
      expect(
        (yield* h.service.waitingItems(threadId)).items.filter((item) => item.kind === "task"),
      ).toEqual([]);
      expect((yield* h.service.waitingWork(threadId)).tasks.map((task) => task.ref)).toEqual([
        "T1",
        "T2",
      ]);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("names no message for a task outcome an agent relays after a later user message", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    const agent = { by: "agent", threadId } as const;
    const filed = yield* h.service.update(
      {
        threadId,
        expectedRevision: 0,
        changes: [{ id: "rotate", text: "Rotate the staging webhook secret", owner: "you" }],
      },
      { by: "user" },
    );
    // The user said it was done, then asked for something else; the agent relays the outcome in
    // that later turn, so either message may have been its source.
    h.turnMessage.current = MessageId.make("message-unrelated");
    h.turnMessage.sole = false;
    const late = yield* h.service.update(
      {
        threadId,
        expectedRevision: filed.revision,
        changes: [{ id: "T1", state: "done", settledFromUser: true, note: "done, rotated it" }],
      },
      agent,
    );
    expect(late.items[0]).toMatchObject({
      state: "done",
      settledBy: "agent",
      note: "done, rotated it",
    });
    expect(late.items[0]).not.toHaveProperty("settledFromMessageId");
    expect(h.turnMessage.anchors).toEqual([filed.items[0]!.createdAt]);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("keeps the message a task outcome came from when the agent only clarifies its note", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    const agent = { by: "agent", threadId } as const;
    const filed = yield* h.service.update(
      {
        threadId,
        expectedRevision: 0,
        changes: [{ id: "rotate", text: "Rotate the staging webhook secret", owner: "you" }],
      },
      { by: "user" },
    );
    h.turnMessage.current = MessageId.make("message-done");
    const settled = yield* h.service.update(
      {
        threadId,
        expectedRevision: filed.revision,
        changes: [{ id: "T1", state: "done", settledFromUser: true, note: "done, rotated it" }],
      },
      agent,
    );
    expect(settled.items[0]).toMatchObject({ settledFromMessageId: "message-done" });
    // An unrelated later turn, its message the one since the task was filed as far as the read
    // knows: a relay that keeps the outcome changes only the note.
    h.turnMessage.current = MessageId.make("message-ci");
    const clarified = yield* h.service.update(
      {
        threadId,
        expectedRevision: settled.revision,
        changes: [{ id: "T1", state: "done", settledFromUser: true, note: "rotated both keys" }],
      },
      agent,
    );
    expect(clarified.items[0]).toMatchObject({
      state: "done",
      settledBy: "agent",
      settledFromMessageId: "message-done",
      note: "rotated both keys",
    });
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("keeps the message a question's answer came from when the agent records it again", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    yield* h.service.questionAsk({ threadId, questions: [{ prompt: "Which region?" }] });
    const record = (notes: string) =>
      h.service.questionUpdate(
        { threadId, id: "Q1", state: "answered", answer: { notes } },
        "agent",
      );
    h.turnMessage.current = MessageId.make("message-answer");
    expect((yield* record("eu-west")).questions[0]).toMatchObject({
      settledFromMessageId: "message-answer",
    });
    // A corrected note in an unrelated later turn is refused, and the answer keeps its message.
    h.turnMessage.current = MessageId.make("message-ci");
    expect((yield* failureOf(record("eu-west-1"))).code).toBe("invalid");
    expect((yield* h.service.get({ threadId })).questions[0]).toMatchObject({
      answer: { notes: "eu-west" },
      settledFromMessageId: "message-answer",
    });
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("keeps the user's Done and dismissal note from an agent without the user's message", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    const agent = { by: "agent", threadId } as const;
    const user = { by: "user" } as const;
    let workspace = yield* h.service.update(
      {
        threadId,
        expectedRevision: 0,
        changes: [{ id: "rotate", text: "Rotate the staging webhook secret", owner: "you" }],
      },
      { by: "user" },
    );
    const write = (
      changes: Parameters<typeof h.service.update>[0]["changes"],
      actor: Parameters<typeof h.service.update>[1],
    ) => h.service.update({ threadId, expectedRevision: workspace.revision, changes }, actor);
    workspace = yield* write([{ id: "rotate", state: "done" }], user);
    expect(
      (yield* write([{ id: "rotate", state: "dropped", note: "Agent cancelled it" }], agent).pipe(
        Effect.flip,
      )).message,
    ).toContain("The user recorded this task's outcome");
    workspace = yield* write([{ id: "rotate", state: "dropped", note: "My reason" }], user);
    expect(
      (yield* write([{ id: "rotate", state: "open" }], agent).pipe(Effect.flip)).message,
    ).toContain("The user recorded this task's outcome");
    expect((yield* h.service.get({ threadId })).items[0]).toMatchObject({
      state: "dropped",
      settledBy: "user",
      note: "My reason",
    });
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("shows a task discussed until the user changes it again", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    const created = yield* h.service.update(
      {
        threadId,
        expectedRevision: 0,
        changes: [{ id: "rotate", text: "Rotate the staging webhook secret", owner: "you" }],
      },
      { by: "user" },
    );
    yield* h.service.markDiscussed({
      threadId,
      messageId: MessageId.make("message-discuss"),
      questionIds: [],
      taskIds: ["rotate", "missing"],
    });
    expect((yield* h.service.waitingItems(threadId)).items).toEqual([
      {
        kind: "task",
        ref: "T1",
        key: "rotate",
        title: "Rotate the staging webhook secret",
        state: "discussing",
        since: expect.any(String),
      },
    ]);
    // Discussing writes no revision, so the user's next write still applies.
    const done = yield* h.service.update(
      { threadId, expectedRevision: created.revision, changes: [{ id: "rotate", state: "done" }] },
      { by: "user" },
    );
    expect(done.items[0]).toMatchObject({ state: "done", settledBy: "user" });
    expect(done.items[0]?.discussedInMessageId).toBeUndefined();
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("never gives a dropped task's number to a new one", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    const created = yield* h.service.update(
      {
        threadId,
        expectedRevision: 0,
        changes: [
          { text: "Rotate the staging webhook secret", owner: "you" },
          { text: "Approve the vendor account", owner: "you" },
        ],
      },
      { by: "user" },
    );
    expect(created.items.map((item) => item.ref)).toEqual(["T1", "T2"]);
    // A rewrite replaces every open item, so T2, the highest number, leaves the list.
    const rewritten = yield* h.service.rewrite(
      {
        threadId,
        expectedRevision: created.revision,
        items: [
          { id: created.items[0]!.id, text: "Rotate the staging webhook secret", owner: "you" },
        ],
      },
      { by: "user" },
    );
    expect(rewritten.items.map((item) => item.ref)).toEqual(["T1"]);
    const added = yield* h.service.update(
      {
        threadId,
        expectedRevision: rewritten.revision,
        changes: [{ text: "Renew the signing certificate", owner: "you" }],
      },
      { by: "user" },
    );
    expect(added.items.map((item) => item.ref)).toEqual(["T1", "T3"]);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("reports from the write itself which items it changed and which tasks it filed", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    const user = { by: "user" } as const;
    const created = yield* h.writes.update(
      {
        threadId,
        expectedRevision: 0,
        changes: [
          { id: "checklist", text: "Write the migration", owner: "agent" },
          { id: "rotate", text: "Rotate the staging webhook secret", owner: "you" },
        ],
      },
      { by: "user" },
    );
    expect([created.changedIds, created.filedTasks]).toEqual([["checklist", "rotate"], ["T1"]]);
    const handed = yield* h.writes.update(
      {
        threadId,
        expectedRevision: created.workspace.revision,
        changes: [
          { id: "checklist", owner: "you" },
          { id: "T1", parentId: null },
        ],
      },
      user,
    );
    // Handing an item over files it; changing a task already filed does not.
    expect([handed.changedIds, handed.filedTasks]).toEqual([["checklist", "rotate"], ["T2"]]);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("refuses an agent filing or rewording a user task in the list", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    const agent = { by: "agent", threadId } as const;
    const refusal = <A>(write: Effect.Effect<A, ThreadWorkspaceError>) =>
      write.pipe(
        Effect.flip,
        Effect.map((error) => error.message),
      );
    const created = yield* h.writes.update(
      {
        threadId,
        expectedRevision: 0,
        changes: [
          { id: "checklist", text: "Write the migration", owner: "agent" },
          { id: "rotate", text: "Rotate the staging webhook secret", owner: "you" },
        ],
      },
      { by: "user" },
    );
    const revision = created.workspace.revision;
    // A writer with no thread to ask in, such as a context review, still files list tasks.
    const internal = yield* h.service.update(
      {
        threadId,
        expectedRevision: revision,
        changes: [{ id: "proposal", text: "Accept the new skill?", owner: "you" }],
      },
      { by: "agent", threadId: undefined },
    );
    expect(internal.items.find((item) => item.id === "proposal")?.ref).toBe("T2");
    // New work for the user is a task question; an agent cannot file it here or hand it over.
    for (const changes of [
      [{ text: "Approve the vendor account", owner: "you" as const }],
      [{ id: "checklist", owner: "you" as const }],
    ])
      expect(
        yield* refusal(
          h.service.update({ threadId, expectedRevision: internal.revision, changes }, agent),
        ),
      ).toContain("question_ask kind task");
    // A task's wording stays, even when handed back to the agent first in the same write.
    for (const changes of [
      [{ id: "T1", text: "Rotate the production secret" }],
      [{ id: "T1", details: "Use the vault" }],
    ])
      expect(
        yield* refusal(
          h.service.update({ threadId, expectedRevision: internal.revision, changes }, agent),
        ),
      ).toContain("never change");
    expect(
      yield* refusal(
        h.service.update(
          {
            threadId,
            expectedRevision: internal.revision,
            changes: [
              { id: "T1", state: "dropped", note: "moot" },
              { id: "T1", owner: "agent" },
            ],
          },
          agent,
        ),
      ),
    ).toContain("goals");
    // The user's own client still edits their task in place.
    const edited = yield* h.service.update(
      {
        threadId,
        expectedRevision: internal.revision,
        changes: [{ id: "T1", text: "Rotate the production secret today" }],
      },
      { by: "user" },
    );
    expect(edited.items.find((item) => item.ref === "T1")?.text).toBe(
      "Rotate the production secret today",
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("files at most the card limit of user tasks in one write, with a clear refusal", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    const tasks = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        text: `Task ${index + 1}`,
        owner: "you" as const,
      }));
    expect(
      (yield* h.service
        .update({ threadId, expectedRevision: 0, changes: tasks(101) }, { by: "user" })
        .pipe(Effect.flip)).message,
    ).toBe(
      "File at most 100 tasks for the user in one list write; split the rest into another call.",
    );
    const written = yield* h.writes.update(
      { threadId, expectedRevision: 0, changes: tasks(100) },
      { by: "user" },
    );
    expect(written.filedTasks).toHaveLength(100);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("names a task by its ref alone, and refuses an id that reads as another's ref", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    const agent = { by: "agent", threadId } as const;
    const created = yield* h.service.update(
      {
        threadId,
        expectedRevision: 0,
        changes: [
          { id: "checklist", text: "Write the migration", owner: "agent" },
          { id: "rotate", text: "Rotate the staging webhook secret", owner: "you" },
        ],
      },
      { by: "user" },
    );
    const refusal = <A>(write: Effect.Effect<A, ThreadWorkspaceError>) =>
      write.pipe(
        Effect.flip,
        Effect.map((error) => error.message),
      );
    // A new item never takes an id that reads as a task ref, so a ref names one row.
    expect(
      yield* refusal(
        h.service.update(
          {
            threadId,
            expectedRevision: created.revision,
            changes: [{ id: "T7", text: "Looks like a task", owner: "agent" }],
          },
          agent,
        ),
      ),
    ).toContain("T7 is not a task in this list");
    // A list saved before the rule can still hold such an id beside the task that has the ref.
    const file = h.path.join(
      h.config.stateDir,
      "thread-workspaces",
      `${NodeCrypto.createHash("sha256").update(threadId).digest("hex")}.json`,
    );
    const stored = JSON.parse(yield* h.fs.readFileString(file));
    stored.workspace.items[0].id = "T1";
    yield* h.fs.writeFileString(file, JSON.stringify(stored));
    expect(
      yield* refusal(
        h.service.update(
          {
            threadId,
            expectedRevision: created.revision,
            changes: [{ id: "T1", text: "Rotate it today" }],
          },
          agent,
        ),
      ),
    ).toContain("T1 names a task and another item's id; use the task's id rotate.");
    // Before one resolver, this rewrite counted T1 as the kept task but wrote the literal row,
    // removing the open task.
    expect(
      yield* refusal(
        h.service.rewrite(
          {
            threadId,
            expectedRevision: created.revision,
            items: [{ id: "T1", text: "Write the migration", owner: "agent" }],
          },
          agent,
        ),
      ),
    ).toContain("T1 names a task and another item's id");
    expect((yield* h.service.get({ threadId })).items.map((item) => item.id)).toEqual([
      "T1",
      "rotate",
    ]);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("numbers tasks saved before task numbers existed when their thread is next read", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    const created = yield* h.service.update(
      {
        threadId,
        expectedRevision: 0,
        changes: [{ text: "Rotate the secret", owner: "you" }],
      },
      { by: "user" },
    );
    const file = h.path.join(
      h.config.stateDir,
      "thread-workspaces",
      `${NodeCrypto.createHash("sha256").update(threadId).digest("hex")}.json`,
    );
    const stored = JSON.parse(yield* h.fs.readFileString(file));
    delete stored.workspace.items[0].ref;
    delete stored.workspace.lastTaskRef;
    yield* h.fs.writeFileString(file, JSON.stringify(stored));
    expect((yield* h.service.waitingItems(threadId)).items).toEqual([
      {
        kind: "task",
        ref: "T1",
        key: created.items[0]!.id,
        title: "Rotate the secret",
        state: "open",
        since: created.items[0]!.createdAt,
      },
    ]);
    expect(JSON.parse(yield* h.fs.readFileString(file)).workspace.items[0].ref).toBe("T1");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("migrates a legacy file once and persists mark annotations outside the list", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    const directory = h.path.join(h.config.stateDir, "thread-workspaces");
    const name = `${NodeCrypto.createHash("sha256").update(threadId).digest("hex")}.json`;
    const file = h.path.join(directory, name);
    yield* h.fs.makeDirectory(directory, { recursive: true });
    yield* h.fs.writeFileString(
      file,
      JSON.stringify({ formatVersion: 2, workspace: { ...fixture, threadId } }),
    );
    const original = yield* h.fs.readFileString(file);
    const preview = yield* h.service.previewTrackedMessages(threadId, [trackedMessage("legacy")]);
    expect(preview.asks).toMatchObject([{ id: "A1", state: "owed" }]);
    yield* h.service.get({ threadId, briefOnly: true });
    expect(yield* h.fs.readFileString(file)).toBe(original);
    expect(yield* h.fs.exists(`${file}.format2.bak`)).toBe(false);
    const first = yield* h.service.get({ threadId });
    expect(first.revision).toBe(fixture.revision);
    expect(first.questions).toEqual([]);
    expect(first.items.find((item) => item.id === "work-1")?.details).toContain(
      "Verified sample behavior",
    );
    const saved = yield* h.fs.readFileString(file);
    expect(JSON.parse(saved).formatVersion).toBe(3);
    expect(yield* h.fs.readFileString(`${file}.format2.bak`)).toBe(original);
    expect(JSON.parse(saved).workspace.markAnnotations).toBeUndefined();
    expect(
      JSON.parse(yield* h.fs.readFileString(h.path.join(h.config.stateDir, "thread-marks", name))),
    ).toEqual(fixture.markAnnotations);
    const reloadedContext = yield* Layer.build(
      Layer.fresh(Workspaces.layer).pipe(Layer.provide(h.dependencies)),
    );
    const reloaded = Context.get(reloadedContext, Workspaces.ThreadWorkspace);
    expect(yield* reloaded.get({ threadId })).toEqual(first);
    expect(yield* h.fs.readFileString(file)).toBe(saved);
    const dirty = JSON.parse(saved);
    const dirtyItem = dirty.workspace.items.find((item: { id: string }) => item.id === "work-1");
    dirtyItem.needsQa = true;
    dirtyItem.details = `Implementation details\n\nrecordedByThreadId: original-author-thread\n\n${JSON.stringify({ ...fixture.verifications[0], verifier: "Stale raw verifier" })}\n\nLater edit`;
    yield* h.fs.writeFileString(file, JSON.stringify(dirty));
    const cleaned = yield* reloaded.get({ threadId });
    const cleanDetails = cleaned.items.find((item) => item.id === "work-1")!.details;
    expect(cleanDetails).toContain("Verified by reviewer (executed) on abc123: partial");
    expect(cleanDetails).toContain("Later edit");
    expect(cleanDetails).not.toContain("recordedByThreadId");
    expect(cleanDetails).not.toContain('"workId"');
    expect(cleaned.items.find((item) => item.id === "work-1")).not.toHaveProperty("needsQa");
    expect(cleaned.revision).toBe(first.revision);
    const cleanedFile = yield* h.fs.readFileString(file);
    yield* reloaded.get({ threadId });
    expect(yield* h.fs.readFileString(file)).toBe(cleanedFile);
    expect(yield* h.fs.readFileString(`${file}.format2.bak`)).toBe(original);
    // Files written before thread questions existed open without them, and the next write adds them.
    const { questions: _questions, ...withoutQuestions } = JSON.parse(cleanedFile).workspace;
    yield* h.fs.writeFileString(
      file,
      JSON.stringify({ formatVersion: 3, workspace: withoutQuestions }),
    );
    expect((yield* reloaded.get({ threadId })).questions).toEqual([]);
    const asked = yield* reloaded.questionAsk({ threadId, questions: [{ prompt: "Ship it?" }] });
    expect(asked.questions.map((question) => question.id)).toEqual(["Q1"]);
    expect(JSON.parse(yield* h.fs.readFileString(file)).workspace.questions).toHaveLength(1);
    yield* h.fs.writeFileString(file, original);
    yield* h.fs.writeFileString(`${file}.format2.bak`, "Preexisting backup bytes");
    yield* reloaded.get({ threadId });
    expect(yield* h.fs.readFileString(`${file}.format2.bak`)).toBe("Preexisting backup bytes");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("reads a legacy workspace and its repairs without writing anything", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    const directory = h.path.join(h.config.stateDir, "thread-workspaces");
    const name = `${NodeCrypto.createHash("sha256").update(threadId).digest("hex")}.json`;
    const file = h.path.join(directory, name);
    const marks = h.path.join(h.config.stateDir, "thread-marks", name);
    yield* h.fs.makeDirectory(directory, { recursive: true });
    const legacy = JSON.stringify({ formatVersion: 2, workspace: { ...fixture, threadId } });
    yield* h.fs.writeFileString(file, legacy);
    const saved = yield* h.service.readSaved(threadId);
    expect(saved).toEqual({ brief: null, questions: [], more: 0 });
    expect(yield* h.fs.readFileString(file)).toBe(legacy);
    expect(yield* h.fs.exists(`${file}.format2.bak`)).toBe(false);
    expect(yield* h.fs.exists(marks)).toBe(false);

    // A migrated file whose details still need the annotation repair a full read saves.
    yield* h.service.get({ threadId });
    yield* h.fs.writeFileString(`${file}.format2.bak`, "Backup bytes");
    const dirty = JSON.parse(yield* h.fs.readFileString(file));
    dirty.workspace.items[0].details = "Details\n\nrecordedByThreadId: another-thread";
    const unrepaired = JSON.stringify(dirty);
    yield* h.fs.writeFileString(file, unrepaired);
    yield* h.service.readSaved(threadId);
    expect(yield* h.fs.readFileString(file)).toBe(unrepaired);
    expect(yield* h.fs.readFileString(`${file}.format2.bak`)).toBe("Backup bytes");
    yield* h.service.get({ threadId });
    expect(yield* h.fs.readFileString(file)).not.toBe(unrepaired);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("reads an accepted answer as answered without saving its delivery", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    yield* h.service.questionAsk({
      threadId,
      questions: [
        { prompt: "Database?", options: [choice("pg", "Postgres"), choice("lite", "SQLite")] },
      ],
    });
    const drafted = yield* h.service.questionDraft({
      threadId,
      answers: { Q1: { chosenOptionIds: ["pg"], notes: "Keep it local." } },
    });
    const revision = drafted.questions[0]!.answer!.draftRevision!;
    h.messages.push(
      userMessage("m1", [answerRecord("Q1", revision, "Postgres", "Keep it local.")]),
    );
    h.threadRuns.push(threadRun("r1", "m1", "queued"));
    expect((yield* h.service.get({ threadId })).questions[0]?.sentInMessageId).toBe("m1");
    h.threadRuns[0] = threadRun("r1", "m1", "running");
    h.acceptTurn("r1");
    const file = h.path.join(
      h.config.stateDir,
      "thread-workspaces",
      `${NodeCrypto.createHash("sha256").update(threadId).digest("hex")}.json`,
    );
    const before = yield* h.fs.readFileString(file);
    const saved = yield* h.service.readSaved(threadId);
    expect(saved.questions[0]).toMatchObject({
      state: "answered",
      answeredBy: "user",
      sentInMessageId: "m1",
      answer: { chosenOptionIds: ["pg"], notes: "Keep it local." },
    });
    expect(yield* h.fs.readFileString(file)).toBe(before);
    yield* h.service.questionList({ threadId, all: true });
    expect(yield* h.fs.readFileString(file)).not.toBe(before);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

const mockOf = (segment: string) => `${segment}-${NodeCrypto.randomUUID()}-html`;
const designChoice = (prompt: string, mockAttachmentId?: string) => ({
  prompt,
  options: [
    {
      id: "tabs",
      title: "Tabs",
      what: "One section at a time.",
      cost: "A click to switch.",
      why: "Short pages.",
      recommended: true,
      ...(mockAttachmentId === undefined ? {} : { mockAttachmentId }),
    },
    { id: "scroll", title: "One scroll", what: "Every section on one page.", marks: ["current"] },
  ],
});

it.effect("tags each design_ask choice on its own, apart from any design group", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    yield* h.writes.designAsk({
      threadId,
      choices: [
        { ...designChoice("How should sections sit?"), targetGroupId: openGoal },
        designChoice("Where does search go?"),
      ],
    });
    expect((yield* h.mirrored()).map((item) => [item.ref, item.group, item.targetGroupId])).toEqual(
      [
        ["Q1", undefined, openGoal],
        ["Q2", undefined, undefined],
      ],
    );
    const refusal = yield* h.writes
      .designAsk({
        threadId,
        choices: [{ ...designChoice("Which icon?"), targetGroupId: closedGoal }],
      })
      .pipe(Effect.flip);
    expect(refusal.code).toBe("invalid");
    expect((yield* h.service.get({ threadId })).questions).toHaveLength(2);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "asks each design_ask choice as its own visual question in one write, each a Waiting row",
  () =>
    Effect.gen(function* () {
      const h = yield* harness();
      const mock = mockOf("thread-test");
      const asked = yield* h.writes.designAsk({
        threadId,
        choices: [
          designChoice("How should sections sit?", mock),
          designChoice("Where does search go?"),
        ],
      });

      expect(asked.questionIds).toEqual(["Q1", "Q2"]);
      const saved = yield* h.service.get({ threadId });
      expect(saved.designGroups).toBeUndefined();
      expect(saved.questions[0]).not.toHaveProperty("design");
      expect(saved.questions[0]).toMatchObject({
        id: "Q1",
        state: "open",
        options: [
          { id: "tabs", label: "Tabs", description: "One section at a time." },
          { id: "scroll", label: "One scroll", description: "Every section on one page." },
        ],
        recommendedOptionIds: ["tabs"],
        multiSelect: false,
        visual: {
          options: [
            {
              optionId: "tabs",
              cost: "A click to switch.",
              why: "Short pages.",
              mockAttachmentId: mock,
            },
            { optionId: "scroll", marks: ["current"] },
          ],
        },
      });

      yield* h.service.questionAsk({ threadId, questions: [{ prompt: "Ship it?" }] });
      const { items } = yield* h.service.waitingItems(threadId);
      expect(items.map((item) => [item.ref, item.group])).toEqual([
        ["Q1", undefined],
        ["Q2", undefined],
        ["Q3", undefined],
      ]);
      expect(waitingMirror(items).waitingCounts).toMatchObject({
        question: 3,
        liveQuestions: 3,
        live: 3,
      });

      // A pick is an ordinary draft answer, so it goes out like any question's answer.
      const drafted = yield* h.service.questionDraft({
        threadId,
        answers: { Q1: { chosenOptionIds: ["scroll"], notes: "Keep search pinned." } },
      });
      expect(drafted.questions[0]?.answer).toMatchObject({
        chosenOptionIds: ["scroll"],
        notes: "Keep search pinned.",
        submittedAt: null,
      });

      const next = yield* h.writes.designAsk({
        threadId,
        choices: [designChoice("What shows first?")],
      });
      expect(next.questionIds).toEqual(["Q4"]);

      const template = '<svg viewBox="0 0 24 24">{{mock}}</svg>';
      yield* h.writes.designAsk({
        threadId,
        choices: [
          {
            prompt: "Which icon?",
            grid: true,
            template,
            options: [
              { id: "moon", title: "Moon", drawing: "<circle r='4'/>", recommended: true },
              { id: "bell", title: "Bell", what: "Rings.", drawing: "<path d='M4 4'/>" },
            ],
          },
        ],
      });
      const grid = (yield* h.service.get({ threadId })).questions[4];
      expect(grid).toMatchObject({
        id: "Q5",
        options: [
          { id: "moon", label: "Moon", description: "" },
          { id: "bell", label: "Bell", description: "Rings." },
        ],
        recommendedOptionIds: ["moon"],
        visual: {
          grid: true,
          template,
          options: [
            { optionId: "moon", drawing: "<circle r='4'/>" },
            { optionId: "bell", drawing: "<path d='M4 4'/>" },
          ],
        },
      });
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("refuses a visual question whose mock is not an HTML page of its thread", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    const refusal = (mockAttachmentId: string) =>
      h.writes
        .designAsk({
          threadId,
          choices: [designChoice("Fine?"), designChoice("Sections?", mockAttachmentId)],
        })
        .pipe(
          Effect.flip,
          Effect.map((error) => error.message),
        );

    expect(yield* refusal(mockOf("thread-other"))).toBe(
      "A mock must be an HTML page of this thread.",
    );
    expect(yield* refusal(mockOf("thread-test").replace(/-html$/, "-png"))).toBe(
      "A mock must be an HTML page of this thread.",
    );
    expect(yield* refusal("../thread-test/escape")).toBe(
      "A mock must be an HTML page of this thread.",
    );
    const duplicate = yield* h.writes
      .designAsk({
        threadId,
        choices: [
          {
            prompt: "Twice?",
            options: [
              { id: "a", title: "A", what: "First." },
              { id: "a", title: "A again", what: "Second." },
            ],
          },
        ],
      })
      .pipe(Effect.flip);
    expect(duplicate.message).toContain("must be unique");
    const saved = yield* h.service.get({ threadId });
    expect([saved.questions, saved.designGroups]).toEqual([[], undefined]);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "adopts a carried design or visual question as a plain question, dropping its mocks",
  () =>
    Effect.gen(function* () {
      const h = yield* harness();
      const question = {
        id: "Q1",
        prompt: "How should sections sit?",
        options: [
          { id: "tabs", label: "Tabs", description: "One at a time." },
          { id: "scroll", label: "One scroll", description: "All on one page." },
        ],
        recommendedOptionIds: [],
        multiSelect: false,
        state: "open" as const,
        createdAt: "2026-12-01T10:00:00.000Z",
        closedAt: null,
        answer: null,
        answeredBy: null,
        replacedBy: null,
      };
      // A peer could name any attachment of this machine as a mock.
      const designed = {
        ...question,
        design: {
          groupId: "G1",
          options: [{ optionId: "tabs", mockAttachmentId: mockOf("thread-elsewhere") }],
        },
      };
      const visual = {
        ...question,
        id: "Q2",
        visual: { options: [{ optionId: "tabs", mockAttachmentId: mockOf("thread-elsewhere") }] },
      };
      const carried = {
        questions: [designed, visual],
        items: [],
        artifacts: [],
        summaryNotes: "",
        childPreamble: "",
      };
      expect(yield* h.service.adopt({ threadId, records: carried })).toBe("adopted");
      const saved = yield* h.service.get({ threadId });
      expect(saved.questions).toEqual([question, { ...question, id: "Q2" }]);
      expect(yield* h.service.adopt({ threadId, records: carried })).toBe("same");
      expect((yield* h.service.waitingItems(threadId)).items[0]?.group).toBeUndefined();
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

const snooze = (
  service: Workspaces.ThreadWorkspace["Service"],
  wake: NonNullable<
    Parameters<Workspaces.ThreadWorkspace["Service"]["questionUpdate"]>[0]["snooze"]
  >["wake"],
  id = "Q1",
  note?: string,
) =>
  service.questionUpdate(
    { threadId, id, state: "deferred", snooze: { wake, ...(note === undefined ? {} : { note }) } },
    "user",
  );
/** Starts the snooze waker against `service`, as the server does, with its own scheduler. */
const startWaker = (
  h: Effect.Success<ReturnType<typeof harness>>,
  service: Workspaces.ThreadWorkspace["Service"],
) =>
  Layer.build(
    QuestionSnoozeWaker.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(Workspaces.ThreadWorkspace, service),
          h.dependencies,
          Scheduler.layer,
        ),
      ),
    ),
  );

it.effect("stores a user's snooze with its note and clears it once the question reopens", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    yield* h.service.questionAsk({ threadId, questions: [{ prompt: "A?" }, { prompt: "B?" }] });
    const snoozed = yield* snooze(
      h.writes,
      { until: "needed" },
      "Q1",
      "  Before you touch billing.  ",
    );
    expect(snoozed.questions[0]).toMatchObject({
      state: "deferred",
      snooze: {
        wake: { until: "needed" },
        note: "Before you touch billing.",
        since: expect.any(String),
      },
    });
    expect((yield* h.mirrored())[0]).toMatchObject({
      state: "deferred",
      snooze: { until: "needed" },
    });
    for (const attempt of [
      h.writes.questionUpdate(
        { threadId, id: "Q2", state: "deferred", snooze: { wake: { until: "reopened" } } },
        "agent",
      ),
      h.writes.questionUpdate({ threadId, id: "Q2", state: "deferred" }, "agent"),
    ])
      expect((yield* Effect.flip(attempt)).message).toBe("Only the user snoozes a question.");
    for (const attempt of [
      h.writes.questionUpdate(
        { threadId, id: "Q1", state: "answered", answer: { notes: "Decided" } },
        "agent",
      ),
      h.writes.questionUpdate({ threadId, id: "Q1", state: "withdrawn" }, "agent"),
    ])
      expect((yield* Effect.flip(attempt)).message).toBe("Q1 is snoozed; leave it until it wakes.");
    // The user can still dismiss a snoozed question.
    yield* snooze(h.writes, { until: "reopened" }, "Q2");
    expect(
      (yield* h.writes.questionUpdate({ threadId, id: "Q2", state: "withdrawn" }, "user"))
        .questions[1]?.state,
    ).toBe("withdrawn");
    // A draft written from another device, such as a phone that knows nothing of snoozes, keeps it.
    const drafted = yield* h.writes.questionDraft({
      threadId,
      answers: { Q1: { chosenOptionIds: [], notes: "Leaning to yes" } },
    });
    expect(drafted.questions[0]).toMatchObject({
      state: "deferred",
      snooze: { wake: { until: "needed" }, note: "Before you touch billing." },
    });
    // The agent reopening a question snoozed until it is needed brings it back to the user.
    const reopened = yield* h.writes.questionUpdate({ threadId, id: "Q1", state: "open" }, "agent");
    expect(reopened.questions[0]?.state).toBe("open");
    expect(reopened.questions[0]?.snooze).toBeUndefined();
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("records a question's wake, keeping it only through a re-snooze or user reopen", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    yield* h.service.questionAsk({
      threadId,
      questions: [{ prompt: "A?" }, { prompt: "B?" }, { prompt: "C?" }],
    });
    yield* TestClock.setTime(DateTime.toEpochMillis(at));
    const reopen = (by: "user" | "agent", id = "Q1") =>
      h.writes
        .questionUpdate({ threadId, id, state: "open" }, by)
        .pipe(Effect.map((workspace) => workspace.questions.find((q) => q.id === id)!));
    // The user's own reopen keeps the card where they clicked it, so it sets no wake time.
    yield* snooze(h.writes, { until: "reopened" });
    expect((yield* reopen("user")).wokenAt).toBeUndefined();
    // The agent reopening a snoozed question wakes it; re-snoozing it and the user reopening it
    // keep the wake time, so its card stays where it woke.
    yield* snooze(h.writes, { until: "needed" });
    expect((yield* reopen("agent")).wokenAt).toBe(DateTime.formatIso(at));
    yield* TestClock.adjust("1 minute");
    yield* snooze(h.writes, { until: "needed" });
    expect((yield* h.service.get({ threadId })).questions[0]).toMatchObject({
      state: "deferred",
      wokenAt: DateTime.formatIso(at),
    });
    expect((yield* reopen("user")).wokenAt).toBe(DateTime.formatIso(at));
    yield* snooze(h.writes, { until: "needed" });
    expect((yield* reopen("agent")).wokenAt).toBe(
      DateTime.formatIso(DateTime.add(at, { minutes: 1 })),
    );
    const answered = yield* h.writes.questionUpdate(
      { threadId, id: "Q1", state: "answered", answer: { notes: "Yes" } },
      "agent",
    );
    expect(answered.questions[0]?.wokenAt).toBeUndefined();
    // Reopening an answer is not a wake.
    expect((yield* reopen("agent")).wokenAt).toBeUndefined();
    // Withdrawing a woken question drops its wake time.
    yield* snooze(h.writes, { until: "needed" }, "Q1");
    expect((yield* reopen("agent", "Q1")).wokenAt).toBeDefined();
    expect(
      (yield* h.writes.questionUpdate({ threadId, id: "Q1", state: "withdrawn" }, "user"))
        .questions[0]?.wokenAt,
    ).toBeUndefined();
    // A user's delivered answer drops the wake time too.
    yield* snooze(h.writes, { until: "needed" }, "Q2");
    expect((yield* reopen("agent", "Q2")).wokenAt).toBeDefined();
    const drafted = yield* h.writes.questionDraft({
      threadId,
      answers: { Q2: { chosenOptionIds: [], notes: "Ship it" } },
    });
    const revision = drafted.questions[1]!.answer!.draftRevision!;
    h.messages.push(userMessage("m-woken", [answerRecord("Q2", revision, "", "Ship it")]));
    h.threadRuns.push(threadRun("r-woken", "m-woken", "running"));
    h.acceptTurn("r-woken");
    const delivered = (yield* h.service.get({ threadId })).questions[1];
    expect(delivered?.state).toBe("answered");
    expect(delivered?.wokenAt).toBeUndefined();
    // Replacing a woken question drops its wake time.
    yield* snooze(h.writes, { until: "needed" }, "Q3");
    expect((yield* reopen("agent", "Q3")).wokenAt).toBeDefined();
    const replaced = yield* h.service.questionAsk({
      threadId,
      questions: [{ prompt: "C2?", replaces: "Q3" }],
    });
    expect(replaced.questions[2]?.state).toBe("replaced");
    expect(replaced.questions[2]?.wokenAt).toBeUndefined();
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "wakes a question snoozed for turns once that many turns completed after the snooze",
  () =>
    Effect.gen(function* () {
      const h = yield* harness();
      yield* h.service.questionAsk({ threadId, questions: [{ prompt: "Flag name?" }] });
      const later = DateTime.add(at, { minutes: 1 });
      // A turn that completed before the snooze, and one that failed after it, do not count.
      h.threadRuns.push(threadRun("before", "m0", "completed", { completedAt: at }));
      yield* TestClock.setTime(DateTime.toEpochMillis(at));
      yield* snooze(h.writes, { until: "turns", turns: 2 });
      h.threadRuns.push(threadRun("failed", "m1", "failed", { completedAt: later }));
      h.threadRuns.push(threadRun("first", "m2", "completed", { completedAt: later }));
      expect(yield* h.writes.wakeSnoozedQuestions(threadId)).toEqual([]);
      yield* h.mirrored();
      yield* startWaker(h, h.writes);
      yield* Queue.clear(h.changed);
      h.threadRuns.push(threadRun("second", "m3", "completed", { completedAt: later }));
      yield* Queue.offer(h.domainEvents, {
        type: "run.updated",
        threadId,
        payload: h.threadRuns.at(-1),
      } as unknown as OrchestrationV2DomainEvent);
      yield* Queue.take(h.changed);
      const [woken] = (yield* h.service.get({ threadId })).questions;
      expect(woken?.state).toBe("open");
      expect(woken?.snooze).toBeUndefined();
      expect(woken?.userChangedAt).toBeUndefined();
      expect(woken?.wokenAt).toBe(DateTime.formatIso(at));
      expect((yield* h.mirrored())[0]).toMatchObject({ state: "open" });
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("wakes a timed snooze that fell due while the server was down, and no other", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    yield* h.service.questionAsk({ threadId, questions: [{ prompt: "A?" }, { prompt: "B?" }] });
    yield* snooze(h.writes, { until: "time", at: "1970-01-01T01:00:00.000Z" });
    yield* snooze(h.writes, { until: "time", at: "1970-01-01T03:00:00.000Z" }, "Q2");
    yield* TestClock.adjust("2 hours");
    // The restarted server reads the workspace from disk and starts its waker.
    const restarted = Context.get(
      yield* Layer.build(Workspaces.layer.pipe(Layer.provide(h.dependencies))),
      Workspaces.ThreadWorkspace,
    );
    const changed = yield* Queue.unbounded<ThreadId>();
    yield* Stream.runForEach(restarted.changes, (id) => Queue.offer(changed, id)).pipe(
      Effect.forkScoped,
    );
    yield* startWaker(h, restarted);
    expect(yield* Queue.take(changed)).toBe(threadId);
    // The workspace was stored before either woke, so neither carries a wake time on disk.
    expect(
      (yield* restarted.get({ threadId })).questions.map(({ state, wokenAt }) => ({
        state,
        wokenAt,
      })),
    ).toEqual([
      { state: "open", wokenAt: "1970-01-01T02:00:00.000Z" },
      { state: "deferred", wokenAt: undefined },
    ]);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("wakes a discussed turns-snoozed question back into the user's waiting count", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    yield* h.service.questionAsk({ threadId, questions: [{ prompt: "Flag name?" }] });
    const later = DateTime.add(at, { minutes: 1 });
    yield* TestClock.setTime(DateTime.toEpochMillis(at));
    yield* snooze(h.writes, { until: "turns", turns: 1 });
    const drafted = yield* h.writes.questionDraft({
      threadId,
      answers: { Q1: { chosenOptionIds: [], notes: "Any convention?" } },
    });
    const revision = drafted.questions[0]!.answer!.draftRevision!;
    h.messages.push(
      userMessage("m1", [
        answerRecord("Q1", revision, "", "Any convention?", THREAD_QUESTION_COMMENTS_ARTIFACT_ID),
      ]),
    );
    h.threadRuns.push(threadRun("done", "m1", "running"));
    h.acceptTurn("done");
    expect((yield* h.mirrored())[0]).toMatchObject({
      state: "discussing",
      deferred: true,
      snooze: { until: "turns", turns: 1 },
    });
    yield* startWaker(h, h.writes);
    yield* Queue.clear(h.changed);
    h.threadRuns[0] = threadRun("done", "m1", "completed", { completedAt: later });
    yield* Queue.offer(h.domainEvents, {
      type: "run.updated",
      threadId,
      payload: h.threadRuns[0],
    } as unknown as OrchestrationV2DomainEvent);
    yield* Queue.take(h.changed);
    const [woken] = (yield* h.service.get({ threadId })).questions;
    expect(woken?.state).toBe("open");
    expect(woken?.discussedInMessageId).toBeUndefined();
    expect((yield* h.mirrored())[0]).toMatchObject({ state: "open" });
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "keeps a timed snooze that arrives while the waker's first startup scan is in flight",
  () =>
    Effect.gen(function* () {
      const h = yield* harness();
      yield* h.service.questionAsk({ threadId, questions: [{ prompt: "A?" }] });
      const scanStarted = yield* Deferred.make<void>();
      const releaseScan = yield* Deferred.make<void>();
      const gated: Workspaces.ThreadWorkspace["Service"] = {
        ...h.writes,
        timedSnoozeWakes: Deferred.succeed(scanStarted, undefined).pipe(
          Effect.andThen(Deferred.await(releaseScan)),
          Effect.andThen(Effect.succeed([])),
        ),
      };
      yield* startWaker(h, gated);
      yield* Deferred.await(scanStarted);
      yield* Queue.clear(h.changed);
      // Snooze arrives after the initial scan started and before it publishes its snapshot.
      yield* snooze(h.writes, { until: "time", at: "1970-01-01T00:01:00.000Z" });
      yield* Queue.take(h.changed);
      yield* Deferred.succeed(releaseScan, undefined);
      yield* TestClock.adjust("2 minutes");
      expect(yield* Queue.take(h.changed)).toBe(threadId);
      expect((yield* h.service.get({ threadId })).questions[0]?.state).toBe("open");
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

const assistantMessage = (
  id: string,
  text: string,
  streaming = false,
): OrchestrationV2ConversationMessage => ({
  id: MessageId.make(id),
  threadId,
  runId: RunId.make("r0"),
  nodeId: null,
  role: "assistant",
  createdBy: "agent",
  creationSource: "provider",
  text,
  attachments: [],
  streaming,
  createdAt: at,
  updatedAt: at,
});
const flagCall = (
  id: string,
  runId: string,
  output: unknown,
  { status = "completed", toolName = "mcp__weave__flag_for_user" } = {},
): OrchestrationV2TurnItem =>
  ({
    id: TurnItemId.make(id),
    threadId,
    runId: RunId.make(runId),
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 0,
    status,
    title: null,
    startedAt: null,
    completedAt: null,
    updatedAt: at,
    type: "dynamic_tool",
    toolName,
    input: {},
    output,
  }) as OrchestrationV2TurnItem;
const RELEASE_REPLY = "Hi Ryan, v2 shipped today and your fix is in it.";

it.effect("flags an earlier message by its one exact quote and refuses any other match", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    h.messages.push(
      assistantMessage("m1", `Release verified.\n\nReply to forward:\n${RELEASE_REPLY}`),
      assistantMessage("m2", "Checked the logs; nothing else changed. Status: green."),
      assistantMessage("m3", "Status: amber.", true),
    );
    const flag = (source: Workspaces.FlagWrite["source"], targetGroupId?: GroupId) =>
      h.service.flag({ threadId, reason: "Ready to send to Ryan", targetGroupId, source });
    const made = yield* flag({ kind: "message", quote: RELEASE_REPLY }, openGoal);
    expect(made.created).toBe(true);
    expect(made.flag).toMatchObject({
      id: "F1",
      targetGroupId: openGoal,
      source: { kind: "message", messageId: "m1", anchor: { text: RELEASE_REPLY } },
    });
    expect(yield* flag({ kind: "message", quote: RELEASE_REPLY })).toEqual({
      flag: made.flag,
      created: false,
    });
    for (const [source, message] of [
      [{ kind: "message", quote: "Hi Ryan, v3" }, "None of your finished messages"],
      [{ kind: "message", quote: "Status: amber." }, "None of your finished messages"],
      [{ kind: "message", quote: "e" }, "More than one of your messages"],
      [{ kind: "message", messageId: MessageId.make("m1"), quote: "e" }, "more than once"],
      [{ kind: "message", messageId: MessageId.make("m3") }, "still being written"],
      [{ kind: "message", messageId: MessageId.make("missing") }, "No assistant message"],
    ] as const)
      expect((yield* flag(source).pipe(Effect.flip)).message).toContain(message);
    expect((yield* flag({ kind: "passage", text: "x" }, closedGoal).pipe(Effect.flip)).code).toBe(
      "invalid",
    );
    const source = yield* h.service.flagSource({ threadId, id: "F1" });
    expect(source).toMatchObject({ messageId: "m1", text: RELEASE_REPLY });
    // A corrected message keeps the flag only while the passage is still there.
    h.messages[0] = assistantMessage("m1", "Release verified. Reply withdrawn.");
    expect(yield* h.service.flagSource({ threadId, id: "F1" }).pipe(Effect.flip)).toMatchObject({
      code: "not_found",
    });
    expect((yield* h.service.get({ threadId })).flags).toHaveLength(1);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("shows a written passage once per run and finds the card that shows it", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    h.threadRuns.push(threadRun("r1", "u1", "running"));
    const write = (text: string) =>
      h.service.flag({ threadId, reason: "Ready to send", source: { kind: "passage", text } });
    const made = yield* write(RELEASE_REPLY);
    expect(made).toMatchObject({ created: true, flag: { id: "F1", runId: "r1" } });
    expect(yield* h.service.flagSource({ threadId, id: "F1" }).pipe(Effect.flip)).toMatchObject({
      code: "not_found",
    });
    h.turnItems.push(
      flagCall("call-1", "r1", { flagId: "F1", sentMessage: RELEASE_REPLY, message: "Shown." }),
    );
    expect(yield* write(RELEASE_REPLY)).toEqual({ flag: made.flag, created: false });
    expect((yield* write("A different reply.")).flag.id).toBe("F2");
    expect(yield* h.service.flagSource({ threadId, id: "F1" })).toMatchObject({
      messageId: "call-1",
      text: RELEASE_REPLY,
    });
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("records the user's Got it, dismissal and restore without a turn or message", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    h.messages.push(assistantMessage("m1", RELEASE_REPLY));
    yield* h.service.flag({
      threadId,
      reason: "Ready to send",
      source: { kind: "message", messageId: MessageId.make("m1") },
    });
    const states = () =>
      h.service
        .waitingItems(threadId)
        .pipe(Effect.map(({ flags }) => flags?.map((row) => `${row.ref}:${row.state}`)));
    expect(yield* states()).toEqual(["F1:open"]);
    const act = (action: "receive" | "unreceive" | "dismiss" | "restore") =>
      h.service.updateFlag({ threadId, id: "F1", action });
    expect((yield* act("receive")).receivedAt).toBeDefined();
    expect(yield* states()).toEqual(["F1:received"]);
    yield* act("dismiss");
    expect(yield* states()).toEqual(["F1:dismissed"]);
    const restored = yield* act("restore");
    expect(restored.receivedAt).toBeDefined();
    expect(restored).not.toHaveProperty("dismissedAt");
    expect(yield* act("unreceive")).not.toHaveProperty("receivedAt");
    expect(yield* states()).toEqual(["F1:open"]);
    expect(h.sends).toEqual([]);
    expect(h.messages).toHaveLength(1);
    expect(
      yield* h.service.updateFlag({ threadId, id: "F9", action: "receive" }).pipe(Effect.flip),
    ).toMatchObject({ code: "not_found" });
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("withdraws a tracked question that steered a run once that run is rolled back", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    yield* Effect.forkScoped(h.service.followQuestionDeliveries);
    const steer = trackedMessage("steer");
    yield* h.service.recordTrackedMessages(threadId, [steer], true);
    yield* Queue.clear(h.changed);
    yield* Queue.offer(h.domainEvents, {
      type: "run.updated",
      threadId,
      payload: threadRun("r1", "u1", "rolled_back", {
        inputMessageIds: [MessageId.make("u1"), steer.id],
      }),
    } as unknown as OrchestrationV2DomainEvent);
    yield* Queue.take(h.changed);
    expect((yield* h.service.get({ threadId })).asks).toMatchObject([
      { id: "A1", state: "withdrawn", withdrawnBecause: "rollback" },
    ]);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("removes a rolled-back run's flags and keeps a cancelled run's", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    yield* Effect.forkScoped(h.service.followQuestionDeliveries);
    for (const id of ["r1", "r2"]) {
      h.threadRuns.splice(0, h.threadRuns.length, threadRun(id, `u-${id}`, "running"));
      const { flag } = yield* h.service.flag({
        threadId,
        reason: "Ready to send",
        source: { kind: "passage", text: `Reply from ${id}` },
      });
      h.turnItems.push(
        flagCall(`call-${id}`, id, { flagId: flag.id, sentMessage: `Reply from ${id}` }),
      );
    }
    yield* Queue.clear(h.changed);
    for (const [id, status] of [
      ["r2", "cancelled"],
      ["r1", "rolled_back"],
    ] as const) {
      yield* Queue.offer(h.domainEvents, {
        type: "run.updated",
        threadId,
        payload: threadRun(id, `u-${id}`, status),
      } as unknown as OrchestrationV2DomainEvent);
    }
    yield* Queue.take(h.changed);
    const workspace = yield* h.service.get({ threadId });
    expect(workspace.flags?.map((flag) => flag.id)).toEqual(["F2"]);
    yield* h.service.flag({
      threadId,
      reason: "Ready to send",
      source: { kind: "passage", text: "Another reply" },
    });
    expect((yield* h.service.get({ threadId })).flags?.map((flag) => flag.id)).toEqual([
      "F2",
      "F3",
    ]);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

const workspaceFile = (h: { readonly path: Path.Path; readonly config: { stateDir: string } }) =>
  h.path.join(
    h.config.stateDir,
    "thread-workspaces",
    `${NodeCrypto.createHash("sha256").update(threadId).digest("hex")}.json`,
  );
const CUT_SHORT_REPLY = "Hi Ryan, the cut-short reply.";
const encodeWireWorkspace = Schema.encodeUnknownEffect(ThreadWorkspaceSchema);

it.effect.each(["cancelled", "interrupted", "failed"] as const)(
  "keeps a passage flag a %s run cut short and shows it from its copy only to clients that ask",
  (status) =>
    Effect.gen(function* () {
      const h = yield* harness();
      yield* Effect.forkScoped(h.service.followQuestionDeliveries);
      h.messages.push(assistantMessage("m0", RELEASE_REPLY));
      h.threadRuns.push(threadRun("r0", "u-r0", "running"));
      // Rolling r0 back writes the workspace, so its event marks every earlier one handled.
      yield* h.service.flag({
        threadId,
        reason: "Ready to send",
        source: { kind: "message", messageId: MessageId.make("m0") },
      });
      h.threadRuns.splice(0, 1, threadRun("r1", "u-r1", "running"));
      const { flag } = yield* h.service.flag({
        threadId,
        reason: "Ready to send",
        source: { kind: "passage", text: CUT_SHORT_REPLY },
      });
      h.turnItems.push(flagCall("call-1", "r1", undefined, { status: "running" }));
      yield* Queue.clear(h.changed);
      for (const run of [threadRun("r1", "u-r1", status), threadRun("r0", "u-r0", "rolled_back")])
        yield* Queue.offer(h.domainEvents, {
          type: "run.updated",
          threadId,
          payload: run,
        } as unknown as OrchestrationV2DomainEvent);
      yield* Queue.take(h.changed);
      expect((yield* h.service.get({ threadId })).flags?.map((kept) => kept.id)).toEqual([flag.id]);
      // A client that predates copies gets the missing passage it already handles.
      expect(
        yield* h.service.flagSource({ threadId, id: flag.id }).pipe(Effect.flip),
      ).toMatchObject({ code: "not_found" });
      const recovered = yield* h.service.flagSource({ threadId, id: flag.id, acceptCopy: true });
      expect(recovered).toEqual({ flag, text: CUT_SHORT_REPLY, fromCopy: true });
      expect(recovered).not.toHaveProperty("messageId");
      // The retry in the next run is the same flag, and shows nothing new.
      h.threadRuns.splice(0, 1, threadRun("r2", "u-r2", "running"));
      expect(
        yield* h.service.flag({
          threadId,
          reason: "Ready to send",
          source: { kind: "passage", text: CUT_SHORT_REPLY },
        }),
      ).toEqual({ flag, created: false });
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("opens a late passage card once it completes, and repeats concurrent retries", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    h.threadRuns.push(threadRun("r1", "u1", "running"));
    const write = () =>
      h.service.flag({
        threadId,
        reason: "Ready to send",
        source: { kind: "passage", text: RELEASE_REPLY },
      });
    const made = yield* Effect.all([write(), write(), write()], { concurrency: "unbounded" });
    expect(made.filter((result) => result.created)).toHaveLength(1);
    expect(new Set(made.map((result) => result.flag.id))).toEqual(new Set(["F1"]));
    expect((yield* h.service.get({ threadId })).flags).toHaveLength(1);
    expect(yield* h.service.flagSource({ threadId, id: "F1", acceptCopy: true })).toMatchObject({
      fromCopy: true,
      text: RELEASE_REPLY,
    });
    h.turnItems.push(flagCall("call-1", "r1", { flagId: "F1", sentMessage: RELEASE_REPLY }));
    const late = yield* h.service.flagSource({ threadId, id: "F1", acceptCopy: true });
    expect(late).toMatchObject({ messageId: "call-1", text: RELEASE_REPLY });
    expect(late).not.toHaveProperty("fromCopy");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("keeps a passage's copy out of every response but its source read", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    h.threadRuns.push(threadRun("r1", "u1", "running"));
    const made = yield* h.service.flag({
      threadId,
      reason: "Ready to send",
      source: { kind: "passage", text: RELEASE_REPLY },
    });
    const stored = yield* h.fs.readFileString(workspaceFile(h));
    expect(stored).toContain(RELEASE_REPLY);
    const workspace = yield* h.service.get({ threadId });
    const updated = yield* h.service.updateFlag({ threadId, id: "F1", action: "receive" });
    const waiting = yield* h.service.waitingItems(threadId);
    for (const response of [
      made,
      workspace,
      yield* h.service.get({ threadId, briefOnly: true }),
      updated,
      waiting,
      // Every other response that carries a workspace is encoded by the wire schema.
      yield* encodeWireWorkspace(JSON.parse(stored).workspace),
    ])
      expect(JSON.stringify(response)).not.toContain(RELEASE_REPLY);
    expect(workspace.flags?.[0]).not.toHaveProperty("copy");
    expect(updated).not.toHaveProperty("copy");
    const source = yield* h.service.flagSource({ threadId, id: "F1", acceptCopy: true });
    expect(source.text).toBe(RELEASE_REPLY);
    expect(source.flag).not.toHaveProperty("copy");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("removes a rolled-back passage's copy from the stored workspace", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    yield* Effect.forkScoped(h.service.followQuestionDeliveries);
    h.threadRuns.push(threadRun("r1", "u1", "running"));
    yield* h.service.flag({
      threadId,
      reason: "Ready to send",
      source: { kind: "passage", text: RELEASE_REPLY },
    });
    yield* Queue.clear(h.changed);
    yield* Queue.offer(h.domainEvents, {
      type: "run.updated",
      threadId,
      payload: threadRun("r1", "u1", "rolled_back"),
    } as unknown as OrchestrationV2DomainEvent);
    yield* Queue.take(h.changed);
    expect(yield* h.fs.readFileString(workspaceFile(h))).not.toContain(RELEASE_REPLY);
    expect(
      yield* h.service.flagSource({ threadId, id: "F1", acceptCopy: true }).pipe(Effect.flip),
    ).toMatchObject({ code: "not_found" });
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("reads and repeats a passage flag stored before copies by its card alone", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    h.threadRuns.push(threadRun("r1", "u1", "running"));
    yield* h.service.flag({
      threadId,
      reason: "Ready to send",
      source: { kind: "passage", text: RELEASE_REPLY },
    });
    const file = workspaceFile(h);
    const stored = JSON.parse(yield* h.fs.readFileString(file));
    delete stored.workspace.flags[0].copy;
    yield* h.fs.writeFileString(file, JSON.stringify(stored));
    expect(
      yield* h.service.flagSource({ threadId, id: "F1", acceptCopy: true }).pipe(Effect.flip),
    ).toMatchObject({ code: "not_found" });
    h.turnItems.push(flagCall("call-1", "r1", { flagId: "F1", sentMessage: RELEASE_REPLY }));
    expect(yield* h.service.flagSource({ threadId, id: "F1", acceptCopy: true })).toMatchObject({
      messageId: "call-1",
      text: RELEASE_REPLY,
    });
    const write = (text: string) =>
      h.service.flag({ threadId, reason: "Ready to send", source: { kind: "passage", text } });
    expect((yield* write(RELEASE_REPLY)).created).toBe(false);
    expect((yield* write("Another reply.")).flag.id).toBe("F2");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("refuses a passage longer than its copy can keep", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    const refusal = yield* h.service
      .flag({
        threadId,
        reason: "Ready to send",
        source: { kind: "passage", text: "x".repeat(THREAD_FLAG_COPY_MAX_LENGTH + 1) },
      })
      .pipe(Effect.flip);
    expect(refusal).toMatchObject({ code: "invalid" });
    expect((yield* h.service.get({ threadId })).flags ?? []).toEqual([]);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("refuses a flag from a delegated thread or with a multiline reason", () =>
  Effect.gen(function* () {
    const h = yield* harness({ remotelyDelegated: true });
    const refusal = yield* h.service
      .flag({ threadId, reason: "Ready", source: { kind: "passage", text: "Reply" } })
      .pipe(Effect.flip);
    expect(refusal.message).toContain("delegated thread");
    const plain = yield* harness();
    expect(
      (yield* plain.service
        .flag({ threadId, reason: "Ready\nnow", source: { kind: "passage", text: "Reply" } })
        .pipe(Effect.flip)).code,
    ).toBe("invalid");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
