import { assert, it } from "@effect/vitest";
import {
  CheckpointScopeId,
  ContextHandoffId,
  ContextTransferId,
  NodeId,
  EventId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2AppThread,
  type OrchestrationV2ContextTransfer,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2Run,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Tracer from "effect/Tracer";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

const layerDatabase = Layer.mergeAll(
  SqlitePersistence.layerMemory,
  ProjectionStore.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
);

it.effect.each(["sqlite"] as const)(
  "loads startup state without obsolete transcript payloads in %s",
  (storage) =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread:completion-reads");
      const runId = RunId.make("run:completion-reads");
      const messageId = MessageId.make("message:completion-reads");
      const instanceId = ProviderInstanceId.make("codex");
      const thread: OrchestrationV2AppThread = {
        id: threadId,
        projectId: ProjectId.make("project:completion-reads"),
        title: "Completion controls",
        providerInstanceId: instanceId,
        modelSelection: { instanceId, model: "test" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        activeProviderThreadId: null,
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
        forkedFrom: null,
        createdBy: "user",
        creationSource: "web",
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: null,
        deletedAt: null,
      };
      const run: OrchestrationV2Run = {
        id: runId,
        threadId,
        ordinal: 2,
        providerInstanceId: instanceId,
        modelSelection: thread.modelSelection,
        providerThreadId: null,
        userMessageId: messageId,
        rootNodeId: NodeId.make("startup:root"),
        activeAttemptId: null,
        status: "queued",
        requestedAt: now,
        startedAt: null,
        completedAt: null,
        checkpointId: null,
        contextHandoffId: null,
      };
      const putThread = (value: OrchestrationV2AppThread) =>
        store.apply({
          id: EventId.make(`event:thread:${value.id}`),
          type: "thread.created",
          threadId: value.id,
          occurredAt: now,
          payload: value,
        });
      const putRun = (value: OrchestrationV2Run) =>
        store.apply({
          id: EventId.make(`event:run:${value.id}:${value.status}`),
          type: "run.updated",
          threadId,
          runId: value.id,
          occurredAt: now,
          payload: value,
        });
      yield* putThread(thread);
      yield* putRun(run);
      const scopeId = CheckpointScopeId.make("startup:shared-scope");
      yield* store.apply({
        id: EventId.make("startup:root-event"),
        type: "node.updated",
        threadId,
        occurredAt: now,
        payload: {
          id: run.rootNodeId!,
          threadId,
          runId,
          parentNodeId: null,
          rootNodeId: run.rootNodeId!,
          kind: "root_turn",
          status: "pending",
          countsForRun: true,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          runtimeRequestId: null,
          checkpointScopeId: scopeId,
          startedAt: null,
          completedAt: null,
        },
      });
      yield* store.apply({
        id: EventId.make("startup:scope-event"),
        type: "checkpoint-scope.created",
        threadId,
        occurredAt: now,
        payload: {
          id: scopeId,
          threadId,
          runId: RunId.make("run:old"),
          nodeId: NodeId.make("startup:earlier-root"),
          parentScopeId: null,
          providerThreadId: null,
          kind: "root_run",
          ordinalWithinParent: 0,
          advancesAppRunCount: true,
          cwd: "/repo/worktree",
          createdAt: now,
        },
      });
      const message = {
        id: messageId,
        threadId,
        runId,
        nodeId: null,
        role: "user" as const,
        text: "Continue",
        attachments: [],
        streaming: false,
        createdBy: "agent" as const,
        creationSource: "server" as const,
        createdAt: now,
        updatedAt: now,
        delegatedCompletion: { parentRunId: RunId.make("parent-run"), generation: 1, taskIds: [] },
      };
      yield* store.apply({
        id: EventId.make("event:input"),
        type: "message.updated",
        threadId,
        runId,
        occurredAt: now,
        payload: message,
      });
      const oldRunId = RunId.make("run:old");
      yield* putRun({ ...run, id: oldRunId, ordinal: 1, status: "completed" });
      const item = {
        id: TurnItemId.make("item:history"),
        threadId,
        runId: oldRunId,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "completed" as const,
        title: "old command",
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        type: "command_execution" as const,
        input: "echo history",
        output: "historical result",
      };
      yield* store.apply({
        id: EventId.make("item-event"),
        type: "turn-item.updated",
        threadId,
        runId: oldRunId,
        occurredAt: now,
        payload: item,
      });
      if (storage === "sqlite") {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`INSERT INTO orchestration_v2_projection_messages
          (message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json)
          VALUES ('obsolete-history', ${threadId}, NULL, NULL, 'assistant', 0,
            ${DateTime.formatIso(now)}, ${DateTime.formatIso(now)}, '{"obsolete":true}')`;
        yield* sql`INSERT INTO orchestration_v2_projection_turn_items
          (turn_item_id, thread_id, run_id, node_id, provider_thread_id, provider_turn_id,
            type, status, ordinal, updated_at, payload_json)
          VALUES ('obsolete-tool', ${threadId}, ${oldRunId}, NULL, NULL, NULL,
            'tool_call', 'completed', 2, ${DateTime.formatIso(now)}, '{"obsolete":true}')`;
        assert.equal((yield* Effect.exit(store.getThreadProjection(threadId)))._tag, "Failure");
      }
      const selected = yield* store.getThreadRecords(threadId, ["runs", "messages"], {
        runIds: [runId],
        messageIds: [messageId],
      });
      assert.deepEqual(Object.keys(selected).sort(), ["messages", "runs", "thread"]);
      assert.deepEqual(
        selected.runs.map((r) => r.id),
        [runId],
      );
      assert.deepEqual(
        selected.messages.map((m) => m.id),
        [messageId],
      );
      assert.deepEqual(
        (yield* store.getThreadRecords(threadId, ["messages"], { messageIds: [] })).messages,
        [],
      );
      assert.deepEqual(
        (yield* store.getThreadRecords(threadId, ["turnItems"], {
          turnItemTypes: ["command_execution"],
          turnItemRunId: oldRunId,
        })).turnItems,
        [item],
      );
      assert.deepEqual(
        (yield* store.getThreadRecords(threadId, ["turnItems"], {
          turnItemTypes: ["command_execution"],
          turnItemRunId: runId,
        })).turnItems,
        [],
      );
      assert.equal(yield* store.getNextTurnItemOrdinal(threadId), storage === "sqlite" ? 3 : 2);
      assert.equal(yield* store.getMessageCount(threadId), storage === "sqlite" ? 2 : 1);
      assert.deepEqual(
        (yield* store.getThreadRecords(threadId, ["messages"], {
          messageRunIds: [runId],
        })).messages.map((message) => message.id),
        [messageId],
      );
      assert.deepEqual(
        (yield* store.getThreadRecords(threadId, ["messages"], { messageRunIds: [] })).messages,
        [],
      );
      assert.deepEqual(
        (yield* store.getThreadRecords(threadId, ["turnItems"], {
          turnItemTypes: ["command_execution"],
          turnItemRunIds: [oldRunId],
        })).turnItems,
        [item],
      );
      assert.deepEqual(
        (yield* store.getThreadRecords(threadId, ["turnItems"], { turnItemRunIds: [] })).turnItems,
        [],
      );
      assert.deepEqual(yield* store.getThreadAttachmentIds(threadId), []);
      if (storage === "sqlite") {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE orchestration_v2_projection_messages SET payload_json = json_object('text', ${"x".repeat(512_000)}, 'attachments', json_array(json_object('id', 'attachment:old'))) WHERE message_id = 'obsolete-history'`;
        assert.deepEqual(yield* store.getThreadAttachmentIds(threadId), ["attachment:old"]);
      }
      const page = yield* store.getTimelinePage(threadId, { view: "activity", limit: 1 });
      assert.deepEqual(
        page.items.map((row) => row.item),
        [item],
      );
      assert.equal(page.hasMore, storage === "sqlite");
      assert.equal(page.totalItems, storage === "sqlite" ? 2 : 1);
      assert.deepEqual(
        (yield* store.getTimelinePage(threadId, { view: "messages", limit: 1 })).items,
        [],
      );
      for (const origin of ["app_owned", "provider_native"] as const) {
        const id = NodeId.make(`startup:${origin}`);
        yield* store.apply({
          id: EventId.make(`startup:${origin}-event`),
          type: "subagent.updated",
          threadId,
          nodeId: id,
          occurredAt: now,
          payload: {
            id,
            threadId,
            runId: oldRunId,
            parentNodeId: run.rootNodeId!,
            origin,
            createdBy: "agent",
            driver: ProviderDriverKind.make("codex"),
            providerInstanceId: instanceId,
            providerThreadId: null,
            childThreadId: null,
            nativeTaskRef: null,
            prompt: "Do the work",
            title: null,
            model: null,
            status: "completed",
            result: null,
            startedAt: now,
            completedAt: now,
            updatedAt: now,
          },
        });
      }
      const context = yield* store.getTurnStartContext(threadId, runId);
      assert.equal(context.thread.id, threadId);
      // A delegated task has runs of its own, so its events are not routed to this turn.
      assert.deepEqual(
        context.subagents.map((subagent) => subagent.origin),
        ["provider_native"],
      );
      assert.deepEqual(
        context.checkpointScopes.map((scope) => scope.id),
        [scopeId],
      );
      assert.equal(context.messages.find((m) => m.id === messageId)?.text, "Continue");
      assert.isTrue(context.hasConversation);
      assert.deepEqual(context.turnItems, []);
      assert.deepEqual(yield* store.getTurnStartHistory(threadId), [item]);
      assert.deepEqual(yield* store.getTurnStartHistory(threadId, [oldRunId]), [item]);
      assert.deepEqual(yield* store.getTurnStartHistory(threadId, [runId]), []);
      assert.deepEqual(yield* store.getTurnStartHistory(threadId, []), []);
      const resultId = TurnItemId.make("interrupt-result");
      assert.isTrue(yield* store.hasUnpairedRunInterruptRequest(threadId, item.id, resultId));
      assert.isFalse(yield* store.hasUnpairedRunInterruptRequest(threadId, resultId, item.id));
      assert.isFalse(
        yield* store.hasUnpairedRunInterruptRequest(
          ThreadId.make("other-thread"),
          item.id,
          resultId,
        ),
      );
      yield* store.apply({
        id: EventId.make("interrupt-result-event"),
        type: "turn-item.updated",
        threadId,
        runId: oldRunId,
        occurredAt: now,
        payload: { ...item, id: resultId },
      });
      assert.isFalse(yield* store.hasUnpairedRunInterruptRequest(threadId, item.id, resultId));
      if (storage === "sqlite") {
        const sql = yield* SqlClient.SqlClient;
        const original = yield* sql<{ payload_json: string }>`SELECT payload_json
          FROM orchestration_v2_projection_turn_items WHERE turn_item_id = ${item.id}`;
        yield* sql`UPDATE orchestration_v2_projection_turn_items
          SET payload_json = 'invalid JSON' WHERE turn_item_id = ${item.id}`;
        assert.isTrue(
          yield* store.hasUnpairedRunInterruptRequest(
            threadId,
            item.id,
            TurnItemId.make("absent-result"),
          ),
        );
        yield* sql`UPDATE orchestration_v2_projection_turn_items
          SET payload_json = ${original[0]!.payload_json} WHERE turn_item_id = ${item.id}`;
      }
      for (const text of ["/compact", " \t/COMPACT\n", "\u00a0/compact\u3000"]) {
        yield* store.apply({
          id: EventId.make("compact-input"),
          type: "message.updated",
          threadId,
          runId,
          occurredAt: now,
          payload: { ...message, text },
        });
        assert.isFalse((yield* store.getTurnStartContext(threadId, runId)).hasConversation);
      }
      const marker = {
        ...message,
        id: MessageId.make("old-compact"),
        runId: oldRunId,
        text: "\t/COMPACT\n",
      };
      yield* store.apply({
        id: EventId.make("old-compact-input"),
        type: "message.updated",
        threadId,
        runId: oldRunId,
        occurredAt: now,
        payload: marker,
      });
      assert.include(
        (yield* store.getTurnStartContext(threadId, runId)).messages.map((m) => m.id),
        marker.id,
      );
      const originalId = MessageId.make("unsent-original");
      yield* store.apply({
        id: EventId.make("unsent-original-event"),
        type: "message.updated",
        threadId,
        runId: oldRunId,
        occurredAt: now,
        payload: { ...message, id: originalId, runId: oldRunId, text: "Original request" },
      });
      yield* putRun({
        ...run,
        id: oldRunId,
        ordinal: 1,
        status: "interrupted",
        userMessageId: originalId,
      });
      const retryId = RunId.make("unsent-retry");
      yield* putRun({ ...run, ordinal: 3, manualContinuationOfRunId: retryId });
      yield* putRun({
        ...run,
        id: retryId,
        ordinal: 2,
        status: "interrupted",
        manualContinuationOfRunId: oldRunId,
      });
      assert.equal(
        (yield* store.getTurnStartContext(threadId, runId)).messages.find(
          (m) => m.id === originalId,
        )?.text,
        "Original request",
      );
      const other = ThreadId.make("other");
      yield* putThread({ ...thread, id: other });
      assert.deepEqual((yield* store.getTurnStartContext(other, runId)).messages, []);
      assert.deepEqual(yield* store.getTurnStartHistory(other, [oldRunId]), []);
      assert.isFalse((yield* store.getTurnStartContext(other, runId)).hasConversation);
      assert.instanceOf(
        yield* store.getTurnStartContext(ThreadId.make("missing"), runId).pipe(Effect.flip),
        ProjectionStore.ProjectionStoreThreadNotFoundError,
      );
      const file = {
        type: "file" as const,
        id: "message-file",
        name: "notes.pdf",
        mimeType: "application/pdf",
        sizeBytes: 12,
      };
      yield* store.apply({
        id: EventId.make("attachment:message-event"),
        type: "message.updated",
        threadId,
        runId,
        occurredAt: now,
        payload: { ...message, attachments: [file] },
      });
      yield* store.apply({
        id: EventId.make("attachment:question-event"),
        type: "turn-item.updated",
        threadId,
        runId: oldRunId,
        occurredAt: now,
        payload: {
          ...item,
          id: TurnItemId.make("attachment:question"),
          type: "user_input_request",
          requestId: RuntimeRequestId.make("attachment:request"),
          questions: [],
          questionAnswer: {
            requestId: "attachment:request",
            answers: { document: ["See document"], image: ["See image"] },
            attachmentsByQuestionId: {
              document: [{ ...file, id: "answer-document" }],
              image: [
                {
                  type: "image",
                  id: "answer-image",
                  name: "photo.png",
                  mimeType: "image/png",
                  sizeBytes: 8,
                },
              ],
            },
          },
        },
      });
      const recordingId = "thread-completion-reads-0b9f6c1e-3c1d-4f7a-9d2e-5a6b7c8d9e0f-webm";
      yield* store.apply({
        id: EventId.make("attachment:recording-event"),
        type: "turn-item.updated",
        threadId,
        runId: oldRunId,
        occurredAt: now,
        payload: {
          ...item,
          id: TurnItemId.make("attachment:recording"),
          type: "dynamic_tool",
          toolName: "mcp__weave__preview_recording_stop",
          input: {},
          output: [
            { type: "text", text: JSON.stringify({ id: recordingId, mimeType: "video/webm" }) },
          ],
        },
      });
      assert.deepEqual((yield* store.getThreadAttachmentIds(threadId)).toSorted(), [
        "answer-document",
        "answer-image",
        "attachment:old",
        "message-file",
        recordingId,
      ]);
    }).pipe(Effect.provide(layerDatabase)),
);

it.effect(
  "counts a native fork's inherited history as conversation for its first /compact in sqlite",
  () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const instanceId = ProviderInstanceId.make("claudeAgent");
      const sourceId = ThreadId.make("thread:fork-source");
      const forkId = ThreadId.make("thread:fork-target");
      const sourceRunId = RunId.make("run:fork-source-third");
      const forkRunId = RunId.make("run:fork-compact");
      const source: OrchestrationV2AppThread = {
        id: sourceId,
        projectId: ProjectId.make("project:fork-compact"),
        title: "Source",
        providerInstanceId: instanceId,
        modelSelection: { instanceId, model: "claude-opus-5-5" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        activeProviderThreadId: null,
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: sourceId },
        forkedFrom: null,
        createdBy: "user",
        creationSource: "web",
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: null,
        deletedAt: null,
      };
      const fork: OrchestrationV2AppThread = {
        ...source,
        id: forkId,
        title: "Fork",
        lineage: { parentThreadId: sourceId, relationshipToParent: "fork", rootThreadId: sourceId },
        forkedFrom: { type: "run", threadId: sourceId, runId: sourceRunId },
      };
      const run = (threadId: ThreadId, id: RunId, status: OrchestrationV2Run["status"]) =>
        ({
          id,
          threadId,
          ordinal: 1,
          providerInstanceId: instanceId,
          modelSelection: source.modelSelection,
          providerThreadId: null,
          userMessageId: MessageId.make(`message:${id}`),
          rootNodeId: NodeId.make(`node:${id}`),
          activeAttemptId: null,
          status,
          requestedAt: now,
          startedAt: null,
          completedAt: null,
          checkpointId: null,
          contextHandoffId: null,
        }) satisfies OrchestrationV2Run;
      const userMessage = (threadId: ThreadId, runId: RunId, text: string) =>
        store.apply({
          id: EventId.make(`event:message:${runId}`),
          type: "message.updated",
          threadId,
          runId,
          occurredAt: now,
          payload: {
            id: MessageId.make(`message:${runId}`),
            threadId,
            runId,
            nodeId: null,
            role: "user",
            text,
            attachments: [],
            streaming: false,
            createdBy: "user",
            creationSource: "web",
            createdAt: now,
            updatedAt: now,
          },
        });
      for (const thread of [source, fork]) {
        yield* store.apply({
          id: EventId.make(`event:thread:${thread.id}`),
          type: "thread.created",
          threadId: thread.id,
          occurredAt: now,
          payload: thread,
        });
      }
      for (const [threadId, value] of [
        [sourceId, run(sourceId, sourceRunId, "completed")],
        [forkId, run(forkId, forkRunId, "queued")],
      ] as const) {
        yield* store.apply({
          id: EventId.make(`event:run:${value.id}`),
          type: "run.updated",
          threadId,
          runId: value.id,
          occurredAt: now,
          payload: value,
        });
      }
      yield* userMessage(sourceId, sourceRunId, "THIRD");
      yield* store.apply({
        id: EventId.make("event:fork-transfer"),
        type: "context-transfer.created",
        threadId: forkId,
        occurredAt: now,
        payload: {
          id: ContextTransferId.make("transfer:fork-compact"),
          type: "fork",
          sourceThreadId: sourceId,
          targetThreadId: forkId,
          sourcePoint: { threadId: sourceId, runId: sourceRunId },
          basePoint: null,
          sourceProviderInstanceId: instanceId,
          targetProviderInstanceId: instanceId,
          targetRunId: forkRunId,
          status: "pending",
          resolution: {
            strategy: "native_fork",
            providerThreadRef: {
              driver: ProviderDriverKind.make("claudeAgent"),
              nativeId: "native-fork-source",
              strength: "strong",
            },
          },
          createdBy: "user",
          error: null,
          createdAt: now,
          updatedAt: now,
          consumedAt: null,
        },
      });
      yield* userMessage(forkId, forkRunId, "/compact");

      assert.isTrue((yield* store.getTurnStartContext(forkId, forkRunId)).hasConversation);
    }).pipe(Effect.provide(layerDatabase)),
);

it.effect("dates the user's previous own message only while a question has a user change", () =>
  Effect.gen(function* () {
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make("thread:question-changes");
    const runId = RunId.make("run:question-changes");
    const instanceId = ProviderInstanceId.make("codex");
    const at = (minute: number) =>
      DateTime.makeUnsafe(`2026-09-04T12:${String(minute).padStart(2, "0")}:00.000Z`);
    const thread: OrchestrationV2AppThread = {
      id: threadId,
      projectId: ProjectId.make("project:question-changes"),
      title: "Questions",
      providerInstanceId: instanceId,
      modelSelection: { instanceId, model: "test" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
      forkedFrom: null,
      createdBy: "user",
      creationSource: "web",
      createdAt: at(0),
      updatedAt: at(0),
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
      waiting: [{ kind: "question", ref: "Q1", key: "Q1", title: "Ship?", state: "open" }],
      waitingCounts: { question: 1, task: 0, discussing: 0, liveQuestions: 1, live: 1 },
    };
    const putThread = (value: OrchestrationV2AppThread, key: string) =>
      store.apply({
        id: EventId.make(`event:thread:${key}`),
        type: "thread.created",
        threadId,
        occurredAt: at(0),
        payload: value,
      });
    yield* putThread(thread, "plain");
    yield* store.apply({
      id: EventId.make("event:run:question-changes"),
      type: "run.updated",
      threadId,
      runId,
      occurredAt: at(0),
      payload: {
        id: runId,
        threadId,
        ordinal: 3,
        providerInstanceId: instanceId,
        modelSelection: thread.modelSelection,
        providerThreadId: null,
        userMessageId: MessageId.make("message:now"),
        rootNodeId: null,
        activeAttemptId: null,
        status: "queued",
        requestedAt: at(30),
        startedAt: null,
        completedAt: null,
        checkpointId: null,
        contextHandoffId: null,
      },
    });
    for (const [id, minute, extra] of [
      ["message:typed", 10, {}],
      ["message:agent", 15, { createdBy: "agent" }],
      ["message:scheduled", 20, { origin: { kind: "scheduled-task", title: "Nightly" } }],
      // Compact and goal turns carry no question context, so they cannot be the cutoff.
      ["message:compact", 26, { text: " /compact" }],
      ["message:goal", 28, { text: "/goal ship it" }],
      ["message:now", 30, {}],
      ["message:later", 40, {}],
    ] as const) {
      yield* store.apply({
        id: EventId.make(`event:${id}`),
        type: "message.updated",
        threadId,
        runId,
        occurredAt: at(minute),
        payload: {
          id: MessageId.make(id),
          threadId,
          runId,
          nodeId: null,
          role: "user",
          text: id,
          attachments: [],
          streaming: false,
          createdBy: "user",
          creationSource: "web",
          createdAt: at(minute),
          updatedAt: at(minute),
          ...extra,
        },
      });
    }
    assert.isNull((yield* store.getTurnStartContext(threadId, runId)).previousUserMessageAt);
    yield* putThread(
      {
        ...thread,
        waiting: [{ ...thread.waiting![0]!, userChangedAt: "2026-09-04T12:25:00Z" }],
      },
      "changed",
    );
    assert.deepEqual(
      (yield* store.getTurnStartContext(threadId, runId)).previousUserMessageAt,
      at(10),
    );
  }).pipe(Effect.provide(layerDatabase)),
);

const threadId = ThreadId.make("turn-start-fields");
const runId = RunId.make("turn-start-fields:run");
const instanceId = ProviderInstanceId.make("codex");

const seedThread = Effect.fn("TurnStartReads.test.seedThread")(function* () {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const now = yield* DateTime.now;
  yield* store.apply({
    id: EventId.make("event:thread"),
    type: "thread.created",
    threadId,
    occurredAt: now,
    payload: {
      id: threadId,
      projectId: ProjectId.make("project"),
      title: "Fields",
      providerInstanceId: instanceId,
      modelSelection: { instanceId, model: "test" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
      forkedFrom: null,
      createdBy: "user",
      creationSource: "web",
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    },
  });
  return { store, now };
});

it.effect("reads the forks both ways and the transfers its handoffs name, and no others", () =>
  Effect.gen(function* () {
    const { store, now } = yield* seedThread();
    const other = ThreadId.make("transfers:other");
    const transfer = (
      name: string,
      type: OrchestrationV2ContextTransfer["type"],
      sourceThreadId: ThreadId,
      targetThreadId: ThreadId,
    ) =>
      store.apply({
        id: EventId.make(`event:${name}`),
        type: "context-transfer.created",
        threadId: targetThreadId,
        occurredAt: now,
        payload: {
          id: ContextTransferId.make(name),
          type,
          sourceThreadId,
          targetThreadId,
          sourcePoint: { threadId: sourceThreadId },
          basePoint: null,
          sourceProviderInstanceId: instanceId,
          targetProviderInstanceId: instanceId,
          targetRunId: null,
          status: "consumed",
          resolution: null,
          createdBy: "user",
          error: null,
          createdAt: now,
          updatedAt: now,
          consumedAt: now,
        },
      });
    yield* transfer("fork-in", "fork", other, threadId);
    yield* transfer("fork-out", "fork", threadId, other);
    yield* transfer("fork-elsewhere", "fork", other, other);
    yield* transfer("result-unnamed", "subagent_result", other, threadId);
    yield* transfer("result-named", "subagent_result", other, threadId);
    const names = Effect.map(store.getTurnStartContext(threadId, runId), (context) =>
      context.contextTransfers.map(({ id }) => String(id)),
    );
    assert.deepEqual(yield* names, ["fork-in", "fork-out"]);

    const providerThreadId = ProviderThreadId.make("transfers:provider-thread");
    yield* store.apply({
      id: EventId.make("event:handoff"),
      type: "context-handoff.updated",
      threadId,
      occurredAt: now,
      payload: {
        id: ContextHandoffId.make("handoff"),
        threadId,
        targetRunId: runId,
        fromProviderThreadIds: [providerThreadId],
        toProviderThreadId: providerThreadId,
        coveredRunOrdinals: { from: 1, to: 1 },
        strategy: "full_thread_summary",
        summaryText: "Earlier work",
        transferId: ContextTransferId.make("result-named"),
        status: "ready",
        summaryMessageId: null,
        createdByProviderInstanceId: null,
        createdAt: now,
        updatedAt: now,
      },
    });
    assert.deepEqual(yield* names, ["fork-in", "fork-out", "result-named"]);
  }).pipe(Effect.provide(layerDatabase)),
);

it.effect("drops the large fields of ended turns only, so ending a running one loses nothing", () =>
  Effect.gen(function* () {
    const { store, now } = yield* seedThread();
    const none = { systemPrompt: 1, tools: 0, mcp: 0, instructions: 0, skills: 0, agents: 0 };
    const large = {
      turnTokenUsage: {
        usageScope: "main_agent" as const,
        usageStatus: "complete" as const,
        hasSubagents: false,
        inputTokens: 7,
        outputTokens: 3,
      },
      contextBreakdown: {
        measuredAt: DateTime.formatIso(now),
        totalTokens: 1,
        categories: { ...none, conversation: 0, other: 0 },
        deferredTokens: 0,
        mcpServers: [],
      },
    };
    const put = (turn: OrchestrationV2ProviderTurn, key: string) =>
      store.apply({
        id: EventId.make(`event:turn:${turn.id}:${key}`),
        type: "provider-turn.updated",
        threadId,
        occurredAt: now,
        payload: turn,
      });
    for (const [ordinal, status] of [
      [1, "completed"],
      [2, "running"],
    ] as const)
      yield* put(
        {
          id: ProviderTurnId.make(status),
          providerThreadId: ProviderThreadId.make("provider-thread"),
          nodeId: NodeId.make(`node:${status}`),
          runAttemptId: null,
          nativeTurnRef: null,
          ordinal,
          status,
          startedAt: now,
          completedAt: null,
          tokenUsage: { usedTokens: 5, updatedAt: DateTime.formatIso(now) },
          ...large,
        },
        "seed",
      );
    const { providerTurns } = yield* store.getTurnStartContext(threadId, runId);
    const [ended, running] = providerTurns;
    assert.equal(ended?.tokenUsage?.usedTokens, 5);
    assert.notProperty(ended, "turnTokenUsage");
    assert.notProperty(ended, "contextBreakdown");

    yield* put({ ...running!, status: "interrupted", completedAt: now }, "end");
    const stored = (yield* store.getThreadRecords(threadId, ["providerTurns"])).providerTurns;
    assert.deepInclude(
      stored.find((turn) => turn.id === running!.id),
      large,
    );
  }).pipe(Effect.provide(layerDatabase)),
);

it.effect(
  "reads a planned Resume's stopped prompt and earlier message as its stored run does",
  () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const threadId = ThreadId.make("thread:planned-resume");
      const instanceId = ProviderInstanceId.make("codex");
      const at = (minute: number) =>
        DateTime.makeUnsafe(`2026-09-04T12:${String(minute).padStart(2, "0")}:00.000Z`);
      yield* store.apply({
        id: EventId.make("event:thread:planned-resume"),
        type: "thread.created",
        threadId,
        occurredAt: at(0),
        payload: {
          id: threadId,
          projectId: ProjectId.make("project:planned-resume"),
          title: "Planned resume",
          providerInstanceId: instanceId,
          modelSelection: { instanceId, model: "test" },
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          activeProviderThreadId: null,
          lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
          forkedFrom: null,
          createdBy: "user",
          creationSource: "web",
          createdAt: at(0),
          updatedAt: at(0),
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
          // The user changed the question after their typed message and before the stopped one.
          waiting: [
            {
              kind: "question",
              ref: "Q1",
              key: "Q1",
              title: "Ship?",
              state: "open",
              userChangedAt: "2026-09-04T12:15:00Z",
            },
          ],
          waitingCounts: { question: 1, task: 0, discussing: 0, liveQuestions: 1, live: 1 },
        },
      });
      const run = (ordinal: number, message: string, fields: Partial<OrchestrationV2Run>) =>
        ({
          id: RunId.make(`run:planned-resume:${ordinal}`),
          threadId,
          ordinal,
          providerInstanceId: instanceId,
          modelSelection: { instanceId, model: "test" },
          providerThreadId: null,
          userMessageId: MessageId.make(message),
          rootNodeId: null,
          activeAttemptId: null,
          status: "interrupted",
          requestedAt: at(ordinal * 10),
          startedAt: null,
          completedAt: null,
          checkpointId: null,
          contextHandoffId: null,
          ...fields,
        }) satisfies OrchestrationV2Run;
      const message = (id: string, minute: number, runId: RunId, extra: object = {}) =>
        store.apply({
          id: EventId.make(`event:${id}`),
          type: "message.updated",
          threadId,
          runId,
          occurredAt: at(minute),
          payload: {
            id: MessageId.make(id),
            threadId,
            runId,
            nodeId: null,
            role: "user",
            text: id,
            attachments: [],
            streaming: false,
            createdBy: "user",
            creationSource: "web",
            createdAt: at(minute),
            updatedAt: at(minute),
            ...extra,
          },
        });
      const earlier = run(1, "message:typed", { status: "completed" });
      const stopped = run(2, "message:stopped", {});
      for (const stored of [earlier, stopped]) {
        yield* store.apply({
          id: EventId.make(`event:${stored.id}`),
          type: "run.updated",
          threadId,
          runId: stored.id,
          occurredAt: at(stored.ordinal * 10),
          payload: stored,
        });
      }
      yield* message("message:typed", 10, earlier.id);
      yield* message("message:stopped", 20, stopped.id);
      const resumed = run(3, "message:resume", {
        status: "starting",
        manualContinuationOfRunId: stopped.id,
      });

      const planned = yield* store.getTurnStartContext(threadId, resumed.id, {
        plannedMessageAt: at(30),
        run: resumed,
      });
      yield* store.apply({
        id: EventId.make("event:run:resume"),
        type: "run.updated",
        threadId,
        runId: resumed.id,
        occurredAt: at(30),
        payload: resumed,
      });
      yield* message("message:resume", 30, resumed.id, {
        origin: { kind: "system", event: "manual continuation" },
      });
      const stored = yield* store.getTurnStartContext(threadId, resumed.id);

      for (const context of [planned, stored]) {
        // The stopped prompt is the Resume's input, so the change since the typed message shows.
        assert.deepEqual(context.previousUserMessageAt, at(10));
        assert.include(
          context.messages.map((each) => each.id),
          MessageId.make("message:stopped"),
        );
      }
    }).pipe(Effect.provide(layerDatabase)),
);

it.effect(
  "finds the user's earlier commands through their index, as reading every message did",
  () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const sql = yield* SqlClient.SqlClient;
      const now = yield* DateTime.now;
      const instanceId = ProviderInstanceId.make("codex");
      const modelSelection = { instanceId, model: "test" };
      const runId = RunId.make("run:commands");
      const [threadId, otherId] = [ThreadId.make("commands"), ThreadId.make("commands:other")];
      for (const id of [threadId, otherId])
        yield* store.apply({
          id: EventId.make(`event:${id}`),
          type: "thread.created",
          threadId: id,
          occurredAt: now,
          payload: {
            id,
            projectId: ProjectId.make("project:commands"),
            title: "Commands",
            providerInstanceId: instanceId,
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            activeProviderThreadId: null,
            lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
            forkedFrom: null,
            createdBy: "user",
            creationSource: "web",
            createdAt: now,
            updatedAt: now,
            archivedAt: null,
            settledOverride: null,
            settledAt: null,
            lastVisitedAt: null,
            deletedAt: null,
          },
        });
      let sent = 0;
      const put = (
        id: string,
        text: string,
        role: "user" | "assistant" = "user",
        thread = threadId,
      ) =>
        Effect.suspend(() =>
          store.apply({
            id: EventId.make(`event:${id}:${(sent += 1)}`),
            type: "message.updated",
            threadId: thread,
            occurredAt: now,
            payload: {
              id: MessageId.make(id),
              threadId: thread,
              runId: null,
              nodeId: null,
              createdBy: role === "user" ? "user" : "agent",
              creationSource: "web",
              role,
              text,
              attachments: [],
              streaming: false,
              createdAt: DateTime.add(now, { seconds: sent }),
              updatedAt: now,
            },
          }),
        );
      const commands = {
        compact: "/compact",
        "compact in capitals": "/COMPACT",
        "compact between spaces": "  \n\t/Compact \r\n",
        "compact between other spaces": "\u3000\u00a0/compact\ufeff\u2028",
        goal: "/goal",
        "goal with words": "/goal ship the new shop",
        "goal after spaces": "\n  /goal pause",
        "goal over lines": "/goal\nship it",
      };
      const others = {
        "compact with words": "/compact now",
        "compact in the middle": "Please run /compact before you go on",
        "goal in the middle": "The word /goal is in here",
        "goal in capitals": "/GOAL ship it",
        "after a zero-width space": "\u200b/compact",
        "another command": "/review",
        "a path": "/home/user/goal",
        ordinary: "Go on",
        nothing: "",
      };
      for (const [id, text] of Object.entries({ ...commands, ...others })) yield* put(id, text);
      yield* put("the agent's", "/compact", "assistant");
      yield* put("another thread's", "/compact", "user", otherId);
      for (let index = 0; index < 40; index += 1) yield* put(`filler ${index}`, "Go on");

      const whitespace =
        " \t\n\r\v\f\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff";
      /** The search as it was before the index. */
      const readingEveryMessage = sql<{ readonly id: string }>`
      SELECT message_id AS id FROM orchestration_v2_projection_messages
      WHERE thread_id = ${threadId} AND (
        (role = 'user' AND lower(trim(json_extract(payload_json, '$.text'), ${whitespace})) = '/compact')
        OR (role = 'user' AND trim(json_extract(payload_json, '$.text'), ${whitespace}) GLOB '/goal*')
      ) ORDER BY created_at ASC, message_id ASC`.pipe(
        Effect.map((rows) => rows.map((row) => row.id)),
      );
      const statements: string[] = [];
      const tracer = Tracer.make({
        span(options) {
          const span = new Tracer.NativeSpan(options);
          const attribute = span.attribute.bind(span);
          span.attribute = (key, value) => {
            if (key === "db.query.text") statements.push(String(value));
            attribute(key, value);
          };
          return span;
        },
      });
      const found = store.getTurnStartContext(threadId, runId).pipe(
        Effect.withTracer(tracer),
        Effect.map(({ messages }) => messages.map((message) => String(message.id))),
      );
      assert.deepEqual(yield* found, Object.keys(commands));
      assert.deepEqual(yield* found, yield* readingEveryMessage);

      // An edit moves a message in or out, and a deleted one is gone.
      yield* put("goal", "Never mind");
      yield* put("ordinary", " /compact");
      yield* sql`DELETE FROM orchestration_v2_projection_messages WHERE message_id = 'compact'`;
      const changed = yield* found;
      assert.deepEqual(changed, yield* readingEveryMessage);
      assert.include(changed, "ordinary");
      assert.notInclude(changed, "goal");
      assert.notInclude(changed, "compact");

      // Reads the commands from their index and the rest by key, never the thread's other messages.
      const query = statements.find((statement) => statement.includes("'/goal*'"));
      assert.isDefined(query);
      const plan = (yield* sql.unsafe<{ readonly detail: string }>(
        `EXPLAIN QUERY PLAN ${query}`,
      )).map((row) => row.detail);
      const reads = plan.filter((step) => step.includes("orchestration_v2_projection_messages"));
      assert.lengthOf(reads, 3);
      for (const step of reads)
        assert.match(
          step,
          /slash_idx \(thread_id=\?\)|INTEGER PRIMARY KEY|autoindex\w* \(message_id=\?\)/,
        );
    }).pipe(Effect.provide(layerDatabase)),
);
