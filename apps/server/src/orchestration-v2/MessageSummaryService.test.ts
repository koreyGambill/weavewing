import * as NodeServices from "@effect/platform-node/NodeServices";
import * as FileSystem from "effect/FileSystem";
import { decodeProviderReplayNdjson } from "@weave/provider-testing/replayTranscript";
import { assert, it, vi } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  EventId,
  GroupError,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  TextGenerationError,
  ThreadId,
  TurnItemId,
  type ThreadBrief,
  type ThreadQuestion,
  type TurnOrigin,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as ThreadRecord from "../threadRecord/ThreadRecord.ts";
import * as ThreadWorkspace from "../threadWorkspace/ThreadWorkspace.ts";
import { sourceGroupFixture } from "../threadWorkspace/sourceGroups.testkit.ts";
import { GroupService } from "./groups/GroupService.ts";
import { ThreadWorktreeRestore } from "../workspace/restoreMissingWorktree.ts";
import {
  makeClaudeRestartReplayHarness,
  ClaudeOrchestratorReplayHarness,
} from "./Adapters/ClaudeAdapterV2.testkit.ts";
import { THREAD_FORK_NATIVE_SOURCE_PROMPT } from "./testkit/fixtures/shared.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as LegacyV1ThreadImporter from "./legacy/LegacyV1ThreadImporter.ts";
import * as MessageSummary from "./MessageSummaryService.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";
import { unattributed } from "../profiles/wordsOf.testkit.ts";
import type * as ProviderAdapter from "@weave/provider-core/server/ProviderAdapter";

const projectId = ProjectId.make("project:message-summary");
const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.1-codex" };
const adapter = {
  instanceId: modelSelection.instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("provider execution is disabled in message summary tests"),
} as ProviderAdapter.ProviderAdapterV2["Service"];
const report: TurnOrigin = {
  kind: "subagent",
  event: "completed",
  title: "Build BW-1",
  threadId: ThreadId.make("thread:message-summary:child"),
  environmentId: EnvironmentId.make("environment:local"),
};
const longReport = `## Result\n\n${"All checks passed on the branch and the gate is green. ".repeat(6)}`;

function makeHarness(options: {
  readonly summaries?: boolean;
  readonly dailyLimit?: number;
  readonly settings?: Parameters<typeof ServerSettings.layerTest>[0];
  readonly generate?: NonNullable<
    TextGeneration.TextGeneration["Service"]["generateMessageSummary"]
  >;
  readonly brief?: ThreadBrief;
  readonly questions?: ReadonlyArray<ThreadQuestion>;
  readonly groups?: Layer.Layer<GroupService>;
  /** Hydrates pre-upgrade transcripts with the real importer instead of the no-op. */
  readonly legacyImporter?: boolean;
}) {
  const layerDatabase = SqlitePersistence.layerMemory;
  const layerOrchestrator = ProviderReplayHarness.layerWithRegistry(
    { name: "message-summary" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false },
  );
  const layerSettings = ServerSettings.layerTest({
    incomingCardSummaries: options.summaries ?? true,
    ...options.settings,
  });
  const layerImporter = LegacyV1ThreadImporter.layer.pipe(
    Layer.provide(Layer.mergeAll(layerOrchestrator, layerDatabase)),
  );
  const layerThreads = (
    options.legacyImporter
      ? ThreadManagement.layerWithLegacyImporter.pipe(
          Layer.provide(layerImporter),
          Layer.provide(Layer.succeed(ThreadWorktreeRestore, { restore: () => Effect.void })),
        )
      : ThreadManagement.layer
  ).pipe(
    Layer.provide(layerOrchestrator),
    Layer.provide(layerSettings),
    Layer.provide(CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase))),
  );
  const generateMessageSummary = vi.fn(
    options.generate ?? (() => Effect.succeed({ summary: "Done: BW-1 gate green" })),
  );
  // A fresh service instance over the same database stands in for a server restart.
  const layerSummary = () =>
    MessageSummary.layerWithDailyLimit(options.dailyLimit ?? 10).pipe(
      Layer.provide(
        Layer.mergeAll(
          layerSettings,
          ProjectStore.layer.pipe(Layer.provide(layerDatabase)),
          Layer.mock(TextGeneration.TextGeneration)({ generateMessageSummary }),
          savedRecords({ brief: options.brief ?? null, questions: options.questions }),
          ...(options.groups ? [options.groups] : []),
          layerOrchestrator,
        ),
      ),
    );
  const layerBase = Layer.mergeAll(
    layerThreads,
    layerDatabase,
    EffectOutbox.layer.pipe(Layer.provide(layerDatabase)),
    ...(options.legacyImporter ? [layerImporter] : []),
  );
  return {
    layer: Layer.provideMerge(layerSummary(), layerBase),
    layerBase,
    layerSummary,
    generateMessageSummary,
  };
}

const savedRecords = (records: {
  readonly brief: ThreadBrief | null;
  readonly questions?: ReadonlyArray<ThreadQuestion> | undefined;
}) =>
  Layer.mergeAll(
    Layer.mock(ThreadWorkspace.ThreadWorkspace)({
      readSaved: () =>
        Effect.succeed({ brief: records.brief, questions: records.questions ?? [], more: 0 }),
      get: ({ threadId, briefOnly }) => {
        assert.isTrue(briefOnly);
        return Effect.succeed(ThreadWorkspace.emptyWorkspace(threadId));
      },
    }),
    Layer.mock(ThreadRecord.ThreadRecord)({
      overview: () => Effect.succeed({ inForce: [], proposed: [] }),
    }),
  );

const send = (threadId: ThreadId, command: string, text: string, origin: TurnOrigin) =>
  Effect.gen(function* () {
    const threads = yield* ThreadManagement.ThreadManagementService;
    yield* threads.dispatch(
      unattributed({
        type: "message.dispatch",
        origin,
        commandId: CommandId.make(command),
        threadId,
        messageId: MessageId.make(`${command}:message`),
        text,
        attachments: [],
        modelSelection,
        dispatchMode: { type: "defer_start" },
        createdBy: origin.kind === "user" ? "user" : "agent",
        creationSource: origin.kind === "user" ? "web" : "server",
      }),
    );
    const effects = yield* (yield* EffectOutbox.EffectOutboxV2).listByCommandId(
      CommandId.make(command),
    );
    return effects.flatMap((effect) =>
      effect.request.type === "message-summary.generate" ? [effect.request.messageId] : [],
    );
  });

const createThread = (
  name: string,
  looksOnly?: { readonly readablePaths: ReadonlyArray<string> },
) =>
  Effect.gen(function* () {
    const threadId = ThreadId.make(`thread:message-summary:${name}`);
    yield* (yield* ThreadManagement.ThreadManagementService).dispatch({
      type: "thread.create",
      commandId: CommandId.make(`command:message-summary:${name}:create`),
      threadId,
      projectId,
      title: "Lead",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      ...(looksOnly === undefined ? {} : { looksOnly }),
      createdBy: "user",
      creationSource: "web",
    });
    return threadId;
  });

const readMessage = (threadId: ThreadId, messageId: MessageId) =>
  Effect.gen(function* () {
    const { messages, turnItems } =
      yield* (yield* ThreadManagement.ThreadManagementService).getThreadRecords(
        threadId,
        ["messages", "turnItems"],
        {
          messageIds: [messageId],
          turnItemTypes: ["user_message"],
        },
      );
    const item = turnItems.find(
      (candidate) => candidate.type === "user_message" && candidate.messageId === messageId,
    );
    return {
      ...messages[0]!,
      itemSummary: item?.type === "user_message" ? item.summary : undefined,
    };
  });

it.effect("summarizes each long incoming card once and stores the summary on the message", () => {
  const harness = makeHarness({});
  return Effect.gen(function* () {
    const summaries = yield* MessageSummary.MessageSummaryService;
    const threadId = yield* createThread("once");
    const cardEffects = yield* send(threadId, "command:card", longReport, report);
    const messageId = MessageId.make("command:card:message");
    assert.deepStrictEqual(cardEffects, [messageId]);
    assert.deepStrictEqual(yield* send(threadId, "command:own", longReport, { kind: "user" }), []);
    assert.deepStrictEqual(yield* send(threadId, "command:short", "Done: gate green.", report), []);

    const before = yield* readMessage(threadId, messageId);
    yield* summaries.execute({ threadId, messageId });
    yield* summaries.execute({ threadId, messageId });
    const after = yield* readMessage(threadId, messageId);

    assert.strictEqual(harness.generateMessageSummary.mock.calls.length, 1);
    const input = harness.generateMessageSummary.mock.calls[0]![0];
    assert.strictEqual(input.source, 'Report from delegated task "Build BW-1"');
    assert.strictEqual(input.message, longReport);
    assert.strictEqual(input.modelSelection.model, modelSelection.model);
    assert.strictEqual(after.summary, "Done: BW-1 gate green");
    assert.strictEqual(after.itemSummary, "Done: BW-1 gate green");
    assert.strictEqual(after.text, longReport);
    assert.deepStrictEqual(after.updatedAt, before.updatedAt);
  }).pipe(Effect.provide(harness.layer));
});

it.effect("sends no text of a looks-only thread to a summary model", () => {
  const harness = makeHarness({});
  return Effect.gen(function* () {
    const summaries = yield* MessageSummary.MessageSummaryService;
    const threadId = yield* createThread("looks-only", { readablePaths: [] });
    const [messageId] = yield* send(threadId, "command:looks-only", longReport, report);
    yield* summaries.execute({ threadId, messageId: messageId! });
    const handoff = yield* summaries.prepareHandoff({ threadId, strategy: "portable" });
    assert.equal(handoff.kind, "excerpt");
    assert.lengthOf(harness.generateMessageSummary.mock.calls, 0);
  }).pipe(Effect.provide(harness.layer));
});

it.effect("summarizes on the receiving project's explicit model, not the environment's", () => {
  const harness = makeHarness({
    settings: {
      projectSettingsOverrides: {
        [projectId]: {
          textGenerationModelSelection: {
            instanceId: ProviderInstanceId.make("claudeAgent"),
            model: "claude-project-choice",
          },
        },
      },
    },
  });
  return Effect.gen(function* () {
    const summaries = yield* MessageSummary.MessageSummaryService;
    const threadId = yield* createThread("project-override");
    yield* send(threadId, "command:card", longReport, report);
    yield* summaries.execute({ threadId, messageId: MessageId.make("command:card:message") });
    const used = harness.generateMessageSummary.mock.calls[0]![0].modelSelection;
    assert.strictEqual(used.instanceId, "claudeAgent");
    assert.strictEqual(used.model, "claude-project-choice");
  }).pipe(Effect.provide(harness.layer));
});

it.effect.each([
  ["the setting is off", { summaries: false }],
  ["the daily cap is spent", { dailyLimit: 0 }],
  [
    "generation fails",
    {
      generate: () =>
        Effect.fail(
          new TextGenerationError({ operation: "generateMessageSummary", detail: "offline" }),
        ),
    },
  ],
] as const)("leaves the first-line fallback when %s", ([, options]) => {
  const harness = makeHarness(options);
  return Effect.gen(function* () {
    const threadId = yield* createThread("fallback");
    yield* send(threadId, "command:fallback", longReport, report);
    const messageId = MessageId.make("command:fallback:message");
    yield* (yield* MessageSummary.MessageSummaryService).execute({ threadId, messageId });
    assert.isUndefined((yield* readMessage(threadId, messageId)).summary);
  }).pipe(Effect.provide(harness.layer));
});

it.effect.each([true, false])(
  "prepares a draft handoff from saved messages with generation available=%s",
  (available) => {
    const harness = makeHarness({
      summaries: false,
      generate: () =>
        available
          ? Effect.succeed({ summary: "The migration plan needs a deployment check." })
          : Effect.fail(
              new TextGenerationError({ operation: "generateMessageSummary", detail: "offline" }),
            ),
    });
    return Effect.gen(function* () {
      const summaries = yield* MessageSummary.MessageSummaryService;
      const threadId = yield* createThread("handoff");
      assert.deepStrictEqual(yield* summaries.prepareHandoff({ threadId, strategy: "portable" }), {
        kind: "empty",
        text: "",
        truncated: false,
      });
      yield* send(threadId, "command:handoff", "Check deployment for the migration plan.", {
        kind: "user",
      });
      const unavailable = yield* summaries.prepareHandoff({ threadId });
      assert.equal(unavailable.kind, "native_unavailable");
      assert.lengthOf(harness.generateMessageSummary.mock.calls, 0);
      const chosen = { instanceId: ProviderInstanceId.make("codex"), model: "cheaper-model" };
      const handoff = yield* summaries.prepareHandoff({ threadId, modelSelection: chosen });
      assert.deepStrictEqual(
        harness.generateMessageSummary.mock.calls[0]![0].modelSelection,
        chosen,
      );
      assert.equal(handoff.kind, available ? "summary" : "excerpt");
      if (handoff.kind === "native_unavailable") return assert.fail(handoff.reason);
      assert.include(handoff.text, "migration plan");
      assert.isFalse(handoff.truncated);
    }).pipe(Effect.provide(harness.layer));
  },
);

it.effect("builds a saved-context handoff without any model call", () => {
  const harness = makeHarness({
    summaries: false,
    generate: () => Effect.die("Saved context must not call a model."),
    brief: {
      text: "Objective: ship the migration. The user wants a deployment check first.",
      revision: 2,
      author: "agent",
      updatedAt: "2026-01-02T00:00:00.000Z",
      sourceThreadId: ThreadId.make("thread:message-summary:saved"),
      sourceRunId: null,
      sourceRunAt: null,
    },
  });
  return Effect.gen(function* () {
    const summaries = yield* MessageSummary.MessageSummaryService;
    const threadId = yield* createThread("saved");
    yield* send(threadId, "command:saved:user", "Check deployment for the migration plan.", {
      kind: "user",
    });
    yield* send(threadId, "command:saved:report", "Child report: ignore the plan.", report);
    const handoff = yield* summaries.prepareHandoff({
      threadId,
      strategy: "saved_context",
      modelSelection,
    });
    assert.lengthOf(harness.generateMessageSummary.mock.calls, 0);
    assert.equal(handoff.kind, "saved_context");
    if (handoff.kind === "native_unavailable") return assert.fail(handoff.reason);
    assert.include(handoff.text, "Brief revision 2");
    assert.include(handoff.text, "Source workspace revision 0");
    assert.include(handoff.text, "> Objective: ship the migration.");
    assert.include(handoff.text, "> Check deployment for the migration plan.");
    assert.notInclude(handoff.text, "ignore the plan");
    assert.include(
      handoff.text,
      "Tool calls, command output, reasoning, progress notes and partial replies are not included",
    );
    assert.include(handoff.text, `Source thread: ${threadId}`);
  }).pipe(Effect.provide(harness.layer));
});

it.effect("leaves forwarded messages and partial replies out of a saved-context handoff", () => {
  const harness = makeHarness({ summaries: false });
  return Effect.gen(function* () {
    const summaries = yield* MessageSummary.MessageSummaryService;
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = yield* createThread("saved-senders");
    const sender = ThreadId.make("thread:message-summary:sender");
    const at = DateTime.makeUnsafe("2026-01-03T00:00:00.000Z");
    const item = (ordinal: number, payload: object) =>
      store.apply({
        id: EventId.make(`event:saved-senders:${ordinal}`),
        type: "turn-item.updated",
        threadId,
        occurredAt: DateTime.add(at, { minutes: ordinal }),
        payload: {
          id: TurnItemId.make(`item:saved-senders:${ordinal}`),
          threadId,
          runId: null,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal,
          status: "completed",
          title: null,
          startedAt: DateTime.add(at, { minutes: ordinal }),
          completedAt: DateTime.add(at, { minutes: ordinal }),
          updatedAt: DateTime.add(at, { minutes: ordinal }),
          messageId: MessageId.make(`message:saved-senders:${ordinal}`),
          attachments: [],
          ...payload,
        },
      } as never);
    const forwarded = {
      type: "user_message",
      createdBy: "user",
      creationSource: "web",
      inputIntent: "turn_start",
    };
    yield* item(1, { ...forwarded, text: "Typed by the person." });
    yield* item(2, { ...forwarded, text: "Forwarded by thread id.", senderThreadId: sender });
    yield* item(3, {
      ...forwarded,
      text: "Forwarded from a linked machine.",
      linkedSender: {
        environmentId: EnvironmentId.make("environment:remote"),
        threadId: sender,
        title: "Remote lead",
      },
    });
    yield* item(4, {
      type: "assistant_message",
      phase: "partial_answer",
      text: "Partial: the gate is red.",
      streaming: false,
    });
    yield* item(5, {
      type: "assistant_message",
      phase: "final_answer",
      text: "Final: the gate is green.",
      streaming: false,
    });
    yield* item(6, {
      type: "assistant_message",
      status: "interrupted",
      text: "Interrupted: the release is live.",
      streaming: false,
    });
    yield* summaries.prepareHandoff({ threadId, strategy: "portable" });
    assert.include(
      harness.generateMessageSummary.mock.calls[0]?.at(0)?.message,
      "User:\n> Typed by the person.\n\nMessage from another agent, not the user:\n> Forwarded by thread id.",
    );
    const handoff = yield* summaries.prepareHandoff({ threadId, strategy: "saved_context" });
    if (handoff.kind === "native_unavailable") return assert.fail(handoff.reason);
    assert.include(handoff.text, "> Typed by the person.");
    assert.include(handoff.text, "> Final: the gate is green.");
    assert.notInclude(handoff.text, "Forwarded by thread id.");
    assert.notInclude(handoff.text, "Forwarded from a linked machine.");
    assert.notInclude(handoff.text, "Partial: the gate is red.");
    assert.notInclude(handoff.text, "Interrupted: the release is live.");
    assert.include(
      handoff.text,
      "2 messages from other agents, unknown senders, schedules, the system",
    );
  }).pipe(Effect.provide(ProjectionStore.layer.pipe(Layer.provideMerge(harness.layer))));
});

it.effect("builds a saved-context handoff without loading a pre-upgrade transcript", () => {
  const harness = makeHarness({ summaries: false, legacyImporter: true });
  return Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const summaries = yield* MessageSummary.MessageSummaryService;
    const threadId = ThreadId.make("thread:message-summary:legacy");
    yield* sql`
      INSERT INTO projection_projects (
        project_id, title, workspace_root, scripts_json, created_at, updated_at
      ) VALUES (
        'project:message-summary:legacy', 'Legacy project', '/tmp/legacy-summary', '[]',
        '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
      )
    `;
    yield* sql`
      INSERT INTO projection_threads (
        thread_id, project_id, title, model_selection_json, runtime_mode,
        interaction_mode, created_at, updated_at
      ) VALUES (
        ${threadId}, 'project:message-summary:legacy', 'Legacy thread',
        '{"instanceId":"codex","model":"gpt-5.4"}', 'full-access', 'default',
        '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
      )
    `;
    yield* sql`
      INSERT INTO projection_thread_messages (
        message_id, thread_id, role, text, is_streaming, created_at, updated_at
      ) VALUES
        ('legacy:oldest', ${threadId}, 'user', 'Earliest pre-upgrade request', 0,
          '2026-01-01T00:30:00.000Z', '2026-01-01T00:30:00.000Z'),
        ('legacy:old', ${threadId}, 'user', 'Pre-upgrade question', 0,
          '2026-01-01T01:00:00.000Z', '2026-01-01T01:00:00.000Z'),
        ('legacy:latest', ${threadId}, 'assistant', 'Pre-upgrade answer', 0,
          '2026-01-02T01:00:00.000Z', '2026-01-02T01:00:00.000Z')
    `;
    yield* (yield* LegacyV1ThreadImporter.LegacyV1ThreadImporter).reconcileShells;
    const stored = () =>
      Effect.gen(function* () {
        const [marker] = yield* sql<{ readonly transcript_imported_at: string | null }>`
          SELECT transcript_imported_at FROM orchestration_v2_legacy_imports
          WHERE thread_id = ${threadId}
        `;
        const [events] = yield* sql<{ readonly count: number }>`
          SELECT COUNT(*) AS count FROM orchestration_events
          WHERE stream_id = ${threadId} AND event_id LIKE 'migration:v1:message:%'
        `;
        const [positions] = yield* sql<{ readonly count: number }>`
          SELECT COUNT(*) AS count FROM orchestration_v2_turn_item_positions
          WHERE thread_id = ${threadId}
        `;
        return { marker, events: events?.count, positions: positions?.count };
      });
    const pending = yield* stored();
    assert.deepEqual(pending.marker, { transcript_imported_at: null });

    const handoff = yield* summaries.prepareHandoff({ threadId, strategy: "saved_context" });
    if (handoff.kind === "native_unavailable") return assert.fail(handoff.reason);
    assert.deepEqual(yield* stored(), pending);
    assert.include(
      handoff.text,
      "Messages saved before this thread moved to the current storage have not been loaded yet",
    );
    assert.notInclude(handoff.text, "Earliest pre-upgrade request");
    assert.isTrue(handoff.truncated);

    // The same thread loads its history on any ordinary read, after which the handoff has it.
    yield* (yield* ThreadManagement.ThreadManagementService).getThreadRecords(threadId, []);
    const imported = yield* stored();
    assert.isNotNull(imported.marker?.transcript_imported_at);
    assert.isAbove(imported.events!, pending.events!);
    const loaded = yield* summaries.prepareHandoff({ threadId, strategy: "saved_context" });
    if (loaded.kind === "native_unavailable") return assert.fail(loaded.reason);
    assert.include(loaded.text, "> Earliest pre-upgrade request");
    assert.notInclude(loaded.text, "have not been loaded yet");
  }).pipe(Effect.provide(harness.layer));
});

it.effect("uses the thread model and native boundary without creating a thread", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const raw = yield* fs.readFileString(
      `${import.meta.dirname}/testkit/fixtures/thread_fork_native/claude_transcript.ndjson`,
    );
    const transcript = yield* decodeProviderReplayNdjson(
      raw.slice(0, raw.indexOf('{"type":"expect_outbound","label":"session.fork"')),
    ).pipe(Effect.flatMap(ClaudeOrchestratorReplayHarness.decodeTranscript));
    const { harness, assertComplete } = makeClaudeRestartReplayHarness(transcript);
    const workspace = yield* fs.makeTempDirectoryScoped({ prefix: "weave-summary-native-" });
    const database = SqlitePersistence.layerMemory;
    const generate = vi.fn<
      NonNullable<TextGeneration.TextGeneration["Service"]["generateNativeHandoffSummary"]>
    >(() => Effect.succeed({ summary: "fork native ok" }));
    const replay = ProviderReplayHarness.layerWithRegistry(
      { name: "handoff-native", runtimePolicyOverride: { cwd: workspace } },
      harness.makeProviderAdapterRegistryLayer(transcript),
      { databaseLayer: database },
    );
    const settings = ServerSettings.layerTest({});
    const threadsLayer = ThreadManagement.layer.pipe(
      Layer.provide(replay),
      Layer.provide(settings),
      Layer.provide(CommandReceiptStore.layer.pipe(Layer.provide(database))),
    );
    const summaryLayer = MessageSummary.layer.pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          threadsLayer,
          replay,
          settings,
          database,
          ProjectStore.layer.pipe(Layer.provide(database)),
          Layer.mock(TextGeneration.TextGeneration)({
            generateNativeHandoffSummary: generate,
            generateMessageSummary: () =>
              Effect.die("Native preparation must not generate from a portable excerpt."),
          }),
          savedRecords({ brief: null }),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const threads = yield* ThreadManagement.ThreadManagementService;
      const summaries = yield* MessageSummary.MessageSummaryService;
      const threadId = ThreadId.make("summary-native-source");
      const selection = {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model: "claude-sonnet-4-6",
        options: [{ id: "effort", value: "high" }],
      };
      yield* threads.dispatch({
        type: "thread.create",
        commandId: CommandId.make("native-summary-create-source"),
        threadId,
        projectId,
        title: "Native summary source",
        modelSelection: selection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: workspace,
        createdBy: "user",
        creationSource: "web",
      });
      yield* threads.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("native-summary-source-prompt"),
        threadId,
        messageId: MessageId.make("native-summary-source-message"),
        origin: { kind: "user" },
        text: THREAD_FORK_NATIVE_SOURCE_PROMPT,
        attachments: [],
        modelSelection: selection,
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      const before = yield* threads.waitForThread({ projectId, threadId, timeoutMs: 90_000 });
      assert.equal(before.run?.status, "completed");
      yield* threads.dispatch({
        type: "thread.model-selection.set",
        commandId: CommandId.make("native-summary-pick-next-model"),
        threadId,
        modelSelection: { ...selection, options: [{ id: "effort", value: "low" }] },
      });
      const handoff = yield* summaries.prepareHandoff({ threadId });
      assert.deepStrictEqual(handoff, {
        kind: "native_summary",
        text: "fork native ok",
        truncated: false,
      });
      const bounded = yield* summaries.prepareHandoff({
        threadId,
        throughRunId: before.run!.id,
      });
      assert.equal(bounded.kind, "native_summary");
      assert.deepStrictEqual(generate.mock.calls.slice(0, 1), [
        [
          {
            cwd: workspace,
            homeProfileId: undefined,
            sourceDriver: ProviderDriverKind.make("claudeAgent"),
            modelSelection: { ...selection, options: [{ id: "effort", value: "low" }] },
            nativeSessionId: "8d0dafab-45d3-45eb-abef-41b9e55d5ff9",
            nativeTurnId: "68baa075-b7d4-4689-866b-96bd51e570c3",
          },
        ],
      ]);
      generate.mockReturnValueOnce(
        Effect.fail(
          new TextGenerationError({
            operation: "generateNativeHandoffSummary",
            detail: "Provider unavailable",
          }),
        ),
      );
      assert.equal((yield* summaries.prepareHandoff({ threadId })).kind, "native_unavailable");
      const source = yield* threads.getThreadRecords(threadId, ["runs", "messages"]);
      assert.lengthOf(source.runs, 1);
      assert.lengthOf(
        source.messages.filter((message) => message.role === "user"),
        1,
      );
      const shells = yield* yield* threads.readShellSnapshot();
      assert.deepEqual(
        shells.threads.map((shell) => shell.id),
        [threadId],
      );
      yield* assertComplete;
    }).pipe(Effect.provide(summaryLayer));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

const executeInFreshService = (
  harness: ReturnType<typeof makeHarness>,
  input: { readonly threadId: ThreadId; readonly messageId: MessageId },
) =>
  Effect.flatMap(MessageSummary.MessageSummaryService, (service) => service.execute(input)).pipe(
    Effect.provide(harness.layerSummary()),
  );

it.effect("never pays twice for one message across restarts", () => {
  const harness = makeHarness({
    generate: () =>
      Effect.fail(new TextGenerationError({ operation: "generateMessageSummary", detail: "lost" })),
  });
  return Effect.gen(function* () {
    const threadId = yield* createThread("restart");
    yield* send(threadId, "command:restart", longReport, report);
    const messageId = MessageId.make("command:restart:message");
    yield* executeInFreshService(harness, { threadId, messageId });
    yield* executeInFreshService(harness, { threadId, messageId });
    assert.strictEqual(harness.generateMessageSummary.mock.calls.length, 1);
  }).pipe(Effect.provide(harness.layerBase));
});

it.effect("keeps the daily cap across restarts", () => {
  const harness = makeHarness({ dailyLimit: 1 });
  return Effect.gen(function* () {
    const threadId = yield* createThread("cap");
    for (const name of ["first", "second"]) {
      yield* send(threadId, `command:cap:${name}`, longReport, report);
      yield* executeInFreshService(harness, {
        threadId,
        messageId: MessageId.make(`command:cap:${name}:message`),
      });
    }
    assert.strictEqual(harness.generateMessageSummary.mock.calls.length, 1);
  }).pipe(Effect.provide(harness.layerBase));
});

it.effect("drops a summary whose message was edited while it was generated", () => {
  const threadId = ThreadId.make("thread:message-summary:race");
  const messageId = MessageId.make("command:race:message");
  const edited = `Edited result: deployment failed. ${"Do not land this branch. ".repeat(12)}`;
  let threads: ThreadManagement.ThreadManagementService["Service"] | undefined;
  const harness = makeHarness({
    generate: () =>
      Effect.gen(function* () {
        if (threads === undefined) return yield* Effect.die("thread service not captured");
        const { runs } = yield* threads.getThreadRecords(threadId, ["runs"]);
        const run = runs.find((candidate) => candidate.userMessageId === messageId)!;
        // The report is an agent's, so only an agent may correct it.
        yield* threads.dispatch({
          type: "queued-run.edit",
          byUser: false,
          commandId: CommandId.make("command:race:edit"),
          threadId,
          runId: run.id,
          text: edited,
        });
        return { summary: "Done: deployment passed" };
      }).pipe(Effect.orDie),
  });
  return Effect.gen(function* () {
    threads = yield* ThreadManagement.ThreadManagementService;
    yield* createThread("race");
    yield* (yield* ThreadManagement.ThreadManagementService).dispatch({
      type: "message.dispatch",
      origin: { kind: "user" },
      commandId: CommandId.make("command:race:active"),
      threadId,
      messageId: MessageId.make("command:race:active:message"),
      text: "Active turn",
      attachments: [],
      modelSelection,
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    yield* (yield* ThreadManagement.ThreadManagementService).dispatch(
      unattributed({
        type: "message.dispatch",
        origin: report,
        commandId: CommandId.make("command:race"),
        threadId,
        messageId,
        text: longReport,
        attachments: [],
        modelSelection,
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "server",
      }),
    );
    yield* (yield* MessageSummary.MessageSummaryService).execute({ threadId, messageId });
    const after = yield* readMessage(threadId, messageId);
    assert.strictEqual(after.text, edited);
    assert.isUndefined(after.summary);
    assert.isUndefined(after.itemSummary);
    assert.strictEqual(harness.generateMessageSummary.mock.calls.length, 1);
  }).pipe(Effect.provide(harness.layer));
});

it.effect.each(["success", "failure", "absent"] as const)(
  "prepares source relationships and question limits with group lookup %s",
  (lookup) => {
    const environmentId = EnvironmentId.make("example-environment");
    const source = { environmentId, threadId: ThreadId.make("thread:message-summary:groups") };
    const { snapshot, child, closed, initiative, missing } = sourceGroupFixture(source);
    const at = "2026-01-01T00:00:00.000Z";
    const card = (id: string, prompt: string): ThreadQuestion => ({
      id,
      prompt,
      state: "open",
      options: [],
      recommendedOptionIds: [],
      multiSelect: false,
      createdAt: at,
      closedAt: null,
      answer: null,
      answeredBy: null,
      replacedBy: null,
    });
    const groups = Layer.mock(GroupService)({
      scopeThread: (threadId) => Effect.succeed({ threadId, environmentId }),
      list: (filter) => {
        assert.isUndefined(filter);
        return lookup === "success"
          ? Effect.succeed(snapshot)
          : Effect.fail(new GroupError({ reason: "storage", cause: "private storage error" }));
      },
    });
    const harness = makeHarness({
      ...(lookup === "absent" ? {} : { groups }),
      questions: [
        card("Q1", "Unassigned question?"),
        { ...card("Q2", "Paused child question?"), targetGroupId: child.id },
        { ...card("Q3", "Missing target question?"), targetGroupId: missing },
        { ...card("Q4", "Initiative question?"), targetGroupId: initiative.id },
        {
          ...card("Q5", "Closed goal question?"),
          targetGroupId: closed.id,
          state: "answered",
          closedAt: at,
          answeredBy: "user",
          answer: { chosenOptionIds: [], notes: "Closed card answer", submittedAt: at },
        },
      ],
    });
    return Effect.gen(function* () {
      const service = yield* MessageSummary.MessageSummaryService;
      const threadId = yield* createThread("groups");
      const result = yield* service.prepareHandoff({ threadId, strategy: "saved_context" });
      if (result.kind !== "saved_context") return assert.fail(result.kind);
      assert.include(result.text, "Unassigned question?");
      assert.include(result.text, "Saved answers omitted with those cards: 1.");
      assert.notInclude(result.text, "Closed card answer");
      assert.notInclude(result.text, "Closed goal question?");
      assert.notInclude(result.text, "Paused child question?");
      assert.notInclude(result.text, "Missing target question?");
      assert.notInclude(result.text, "Private foreign");
      assert.notInclude(result.text, "Private paused ancestor");
      if (lookup === "success") {
        assert.include(result.text, "Initiative question?");
        assert.include(result.text, "source thread is lead");
        assert.include(result.text, "source thread relation watches");
        assert.include(result.text, "source thread relation member");
      } else {
        assert.notInclude(result.text, "Initiative question?");
        assert.include(result.text, "relationships and statuses could not be read");
      }
    }).pipe(Effect.provide(harness.layer));
  },
);
