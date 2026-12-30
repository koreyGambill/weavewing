import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  ChatAttachmentId,
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderTurnId,
  RunAttemptId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2Command,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2Run,
} from "@weave/contracts";
import * as IdAllocator from "@weave/provider-core/server/IdAllocator";
import {
  lacksSteeredMessage,
  numberedTurnOrigins,
  turnInputMessageIds,
} from "@weave/shared/messageReactions";
import { checkpointWorkspace } from "@weave/provider-testing/replayWorkspace";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { workspacePreparationRetryRunIds } from "../../../../../packages/client-runtime/src/state/turnItemPresentation.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { ClaudeProviderCapabilitiesV2 } from "../Adapters/ClaudeAdapterV2.ts";
import * as EffectOutbox from "../EffectOutbox.ts";
import * as EffectWorker from "../EffectWorker.ts";
import * as EventSink from "../EventSink.ts";
import * as Orchestrator from "../Orchestrator.ts";
import * as ProjectionStore from "../ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../ProviderAdapterRegistry.ts";
import * as ProviderRuntimeRecovery from "../ProviderRuntimeRecoveryService.ts";
import * as ProviderTurnStartService from "../ProviderTurnStartService.ts";
import { userFacingDispatchErrorMessage } from "../UserFacingErrors.ts";
import { CLAUDE_MODEL_SELECTION } from "./fixtures/shared.ts";
import * as ProviderReplayHarness from "./ProviderReplayHarness.ts";
import { unattributed } from "../../profiles/wordsOf.testkit.ts";
import { type CapturedTurn, makeTestAdapter, waitForIdle } from "./ScriptedSwitchAdapter.ts";

const threadId = ThreadId.make("thread:restart-resend");
const projectId = ProjectId.make("project:restart-resend");
const model = { ...CLAUDE_MODEL_SELECTION, model: "claude-chosen" };
const attachment = {
  type: "image" as const,
  id: ChatAttachmentId.make("restart-resend-picture"),
  name: "picture.png",
  mimeType: "image/png",
  sizeBytes: 1,
};
/** Lets agents steer a turn that runs a tool, so that numbered messages join it too. */
const capabilities = {
  ...ClaudeProviderCapabilitiesV2,
  turns: { ...ClaudeProviderCapabilitiesV2.turns, activeSteeringInterruptsTools: false },
};
type Settings = NonNullable<Parameters<typeof ServerSettings.layerTest>[0]>;

const settled = Effect.fnUntraced(function* (
  type: EffectOutbox.OrchestrationEffectRequestV2["type"],
) {
  const outbox = yield* EffectOutbox.EffectOutboxV2;
  for (const { id } of yield* outbox.listUnsettled({ threadId, effectTypes: [type] }))
    yield* outbox.awaitSettled(id);
});

/** The thread also looks idle until a continuation starts and while a checkpoint is handled. */
const settle = Effect.gen(function* () {
  yield* settled("provider-runtime.continue");
  yield* settled("provider-thread.rollback");
  yield* waitForIdle(threadId);
  yield* settled("checkpoint.capture");
  yield* (yield* EffectWorker.OrchestrationEffectWorkerV2).drain();
});

/** Servers that run one after another on one database file and share a record of provider prompts. */
const setUp = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "weave-restart-resend-" });
  const cwd = yield* checkpointWorkspace("restart-resend");
  const prompts = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
  const database = SqlitePersistence.layerFromPath(`${stateDir}/state.sqlite`).pipe(
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  const server = (
    options: {
      readonly settings?: Settings;
      readonly worker?: boolean;
      /** Resolved once the first turn runs a tool, which it never ends. */
      readonly holdFirstTurn?: Deferred.Deferred<void>;
      readonly wrapProjectionStore?: NonNullable<
        Parameters<typeof ProviderReplayHarness.layerWithRegistry>[2]
      >["wrapProjectionStore"];
    } = {},
  ) => {
    const settings: Settings = { continueThreadsAfterServerUpdate: true, ...options.settings };
    const runtime = Layer.merge(
      ProviderReplayHarness.layerWithRegistry(
        {
          name: "restart-resend",
          runtimePolicyOverride: {
            cwd,
            approvalPolicy: "never",
            sandboxPolicy: { type: "readOnly" },
          },
        },
        ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: CLAUDE_MODEL_SELECTION.instanceId,
            driver: ProviderDriverKind.make("claudeAgent"),
            capabilities,
            modelSelection: CLAUDE_MODEL_SELECTION,
            responseByRunOrdinal: {},
            capturedTurns: prompts,
            ...(options.holdFirstTurn === undefined
              ? {}
              : {
                  holdFirstTurn: options.holdFirstTurn,
                  heldRunningToolCall: {
                    id: TurnItemId.make("restart-resend:tool"),
                    toolName: "probe",
                  },
                }),
          }),
        ]),
        {
          databaseLayer: database,
          runEffectWorker: options.worker === true,
          ...(options.wrapProjectionStore === undefined
            ? {}
            : { wrapProjectionStore: options.wrapProjectionStore }),
          serverSettings: settings,
        },
      ),
      database,
    );
    return ProviderRuntimeRecovery.layer.pipe(
      Layer.provideMerge(
        Layer.mergeAll(runtime, IdAllocator.layer, ServerSettings.layerTest(settings)),
      ),
    );
  };
  const recover = (trigger: "startup" | "shutdown") =>
    ProviderRuntimeRecovery.ProviderRuntimeRecoveryService.use((recovery) =>
      recovery.reconcile(trigger),
    );
  /** Starts a server after the last one ended, and waits until nothing moves by itself. */
  const start = (settings?: Settings) => {
    const options = settings === undefined ? {} : { settings };
    // As at a real start, recovery ends before the worker takes anything.
    return recover("startup").pipe(
      Effect.provide(server(options)),
      Effect.andThen(
        settle.pipe(Effect.andThen(read), Effect.provide(server({ worker: true, ...options }))),
      ),
    );
  };
  return {
    server,
    recover,
    start,
    sent: Ref.get(prompts).pipe(Effect.map((turns) => turns.map((turn) => turn.text))),
    prompts: Ref.get(prompts),
  };
});

const read = Orchestrator.OrchestratorV2.use((orchestrator) =>
  orchestrator.getThreadProjection(threadId),
);
const dispatch = (command: OrchestrationV2Command) =>
  Orchestrator.OrchestratorV2.use((orchestrator) => orchestrator.dispatch(unattributed(command)));

const send = (
  text: string,
  options: Partial<Extract<OrchestrationV2Command, { type: "message.dispatch" }>> = {},
) =>
  dispatch({
    type: "message.dispatch",
    commandId: CommandId.make(`restart-resend:${text}`),
    threadId,
    messageId: MessageId.make(`restart-resend:${text}`),
    text,
    attachments: [],
    modelSelection: CLAUDE_MODEL_SELECTION,
    origin: { kind: "user" },
    createdBy: "user",
    creationSource: "web",
    dispatchMode: { type: "start_immediately" },
    ...options,
  });

const create = dispatch({
  type: "thread.create",
  commandId: CommandId.make("restart-resend:create"),
  threadId,
  projectId,
  title: "Restart resend",
  modelSelection: CLAUDE_MODEL_SELECTION,
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
  createdBy: "user",
  creationSource: "web",
});

/** What the worker leaves when the process dies while it opens the provider session. */
const claimStart = SqlClient.SqlClient.use(
  (sql) => sql`UPDATE orchestration_v2_effect_outbox
    SET status = 'running', attempt_count = attempt_count + 1
    WHERE effect_type = 'provider-turn.start' AND status = 'pending'`,
);

/** What a start commits right before the prompt goes out, and what a provider may record after. */
const storeRunning = Effect.fn(function* (
  turn?: Partial<OrchestrationV2ProviderTurn>,
  output?: "reasoning",
) {
  const events = yield* EventSink.EventSinkV2;
  const projection = yield* read;
  const run = projection.runs.at(-1)!;
  const attempt = projection.attempts.find((row) => row.id === run.activeAttemptId)!;
  const node = projection.nodes.find((row) => row.id === run.rootNodeId)!;
  const now = yield* DateTime.now;
  const scope = { threadId, runId: run.id, occurredAt: now };
  const providerTurnId = ProviderTurnId.make(`turn:${attempt.id}`);
  const started = { status: "running" as const, startedAt: now };
  yield* events.write({
    events: [
      {
        ...scope,
        id: EventId.make(`${attempt.id}:run`),
        type: "run.updated",
        payload: { ...run, ...started },
      },
      {
        ...scope,
        id: EventId.make(`${attempt.id}:attempt`),
        type: "run-attempt.updated",
        payload: { ...attempt, ...started },
      },
      {
        ...scope,
        id: EventId.make(`${attempt.id}:node`),
        type: "node.updated",
        payload: { ...node, ...started },
      },
      ...(turn === undefined
        ? []
        : [
            {
              ...scope,
              id: EventId.make(`${attempt.id}:turn`),
              type: "provider-turn.updated" as const,
              payload: {
                id: providerTurnId,
                providerThreadId: run.providerThreadId!,
                nodeId: node.id,
                runAttemptId: attempt.id,
                nativeTurnRef: null,
                ordinal: 1,
                ...started,
                completedAt: null,
                ...turn,
              },
            },
          ]),
      ...(output === undefined
        ? []
        : [
            {
              ...scope,
              id: EventId.make(`${attempt.id}:output`),
              type: "turn-item.updated" as const,
              payload: {
                id: TurnItemId.make(`${attempt.id}:output`),
                threadId,
                runId: run.id,
                nodeId: node.id,
                providerThreadId: run.providerThreadId,
                providerTurnId,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: 150,
                ...started,
                title: null,
                completedAt: null,
                updatedAt: now,
                type: output,
                text: "Let me see",
                streaming: true,
              },
            },
          ]),
    ],
  });
});

const agentOrigin = {
  kind: "thread" as const,
  event: "message" as const,
  title: "Helper",
  threadId: ThreadId.make("thread:restart-resend-helper"),
  environmentId: EnvironmentId.make("environment:replay"),
  reply: "not expected" as const,
};

type Delivery = "never picked up" | "started" | "unread" | "read";

/** Steers a message into the running first turn and leaves its delivery as the crash found it. */
const steerThenCrash = <E = never>(
  server: Effect.Success<typeof setUp>["server"],
  delivery: Delivery,
  after?: Effect.Effect<
    void,
    E,
    SqlClient.SqlClient | Orchestrator.OrchestratorV2 | EventSink.EventSinkV2
  >,
  more: Effect.Effect<unknown, Error, Orchestrator.OrchestratorV2> = Effect.void,
  cut = "Also the import",
) =>
  Effect.gen(function* () {
    const holdFirstTurn = yield* Deferred.make<void>();
    yield* Effect.gen(function* () {
      yield* create;
      yield* send("First");
      yield* Deferred.await(holdFirstTurn);
      const sink = yield* EventSink.EventSinkV2;
      yield* sink.stream({ threadId }).pipe(
        Stream.filter(
          ({ event }) =>
            event.type === "turn-item.updated" && event.payload.type === "dynamic_tool",
        ),
        Stream.take(1),
        Stream.runDrain,
      );
      const targetRunId = (yield* read).runs[0]!.id;
      const steer = { dispatchMode: { type: "steer_active" as const, targetRunId } };
      const agent = {
        createdBy: "agent" as const,
        creationSource: "mcp" as const,
        origin: agentOrigin,
      };
      yield* send("From a helper", { ...steer, ...agent });
      yield* send("Also the import", steer);
      yield* send("From a helper again", { ...steer, ...agent });
      yield* more;
      yield* settled("provider-turn.steer");
    }).pipe(Effect.provide(server({ worker: true, holdFirstTurn })));
    // The process is gone: put back what only a crash leaves behind.
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE orchestration_v2_projection_provider_sessions
        SET status = 'ready', payload_json = json_set(payload_json, '$.status', 'ready')`;
      yield* sql`UPDATE orchestration_v2_projection_provider_threads
        SET status = 'active', payload_json = json_set(payload_json, '$.status', 'active')`;
      if (delivery === "never picked up" || delivery === "started") {
        yield* sql`UPDATE orchestration_v2_effect_outbox
          SET status = ${delivery === "started" ? "running" : "pending"},
            attempt_count = ${delivery === "started" ? 1 : 0}, completed_at = NULL
          WHERE effect_type = 'provider-turn.steer'
            AND json_extract(payload_json, '$.messageId') = ${`restart-resend:${cut}`}`;
      }
      if (delivery === "unread") {
        const item = (yield* read).turnItems.find(
          (row) => row.type === "user_message" && row.text === cut,
        )!;
        yield* (yield* EventSink.EventSinkV2).write({
          events: [
            {
              id: EventId.make("restart-resend:unread"),
              type: "turn-item.updated",
              threadId,
              occurredAt: yield* DateTime.now,
              payload: { ...item, status: "pending", completedAt: null },
            },
          ],
        });
      }
      if (after !== undefined) yield* after;
    }).pipe(Effect.provide(server()));
  });

const inputs = (run: OrchestrationV2Run | undefined) =>
  run?.inputMessageIds?.map((id) => id.replace("restart-resend:", ""));

const live = (name: string, test: ReturnType<typeof scoped<void, Error>>) =>
  it.live(name, () => test);
const scoped = <A, E>(
  test: Effect.Effect<A, E, import("effect/Scope").Scope | NodeServices.NodeServices>,
) => test.pipe(Effect.scoped, Effect.provide(NodeServices.layer));

describe("a user's message that a restart kept from the agent", () => {
  live(
    "does not put back a stale hold over a turn delivered by the previous server",
    scoped(
      Effect.gen(function* () {
        const { server, sent } = yield* setUp;
        yield* Effect.gen(function* () {
          yield* create;
          yield* send("First");
          const run = (yield* read).runs[0]!;
          const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
          const oldServerStarts = ProviderTurnStartService.ProviderTurnStartServiceV2.use((turns) =>
            turns.start({ threadId, runId: run.id }),
          ).pipe(Effect.provide(server()));
          const recovery = yield* ProviderRuntimeRecovery.make.pipe(
            Effect.provideService(ProjectionStore.ProjectionStoreV2, {
              ...projectionStore,
              getRuntimeRecoveryProjection: (id) =>
                projectionStore.getRuntimeRecoveryProjection(id).pipe(Effect.tap(oldServerStarts)),
            }),
          );
          yield* recovery.reconcile("startup");
          assert.deepEqual(yield* sent, ["First"]);
          assert.equal((yield* read).runs[0]?.status, "completed");
        }).pipe(Effect.provide(server({ settings: { continueThreadsAfterServerUpdate: false } })));
      }),
    ),
  );

  live(
    "is still held when the previous server keeps writing to the thread",
    scoped(
      Effect.gen(function* () {
        const { server } = yield* setUp;
        yield* Effect.gen(function* () {
          yield* create;
          yield* send("First");
          yield* storeRunning();
          const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
          let reads = 0;
          const oldServerWrites = Effect.suspend(() => {
            reads += 1;
            if (reads > 5) return Effect.void;
            return dispatch({
              type: "thread.metadata.update",
              commandId: CommandId.make(`restart-resend:rename:${reads}`),
              threadId,
              title: `Renamed ${reads}`,
            }).pipe(Effect.orDie);
          });
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const recovery = yield* ProviderRuntimeRecovery.make.pipe(
            Effect.provideService(ProjectionStore.ProjectionStoreV2, {
              ...projectionStore,
              getRuntimeRecoveryProjection: (id) =>
                projectionStore
                  .getRuntimeRecoveryProjection(id)
                  .pipe(
                    Effect.tap(
                      oldServerWrites.pipe(
                        Effect.provideService(Orchestrator.OrchestratorV2, orchestrator),
                      ),
                    ),
                  ),
            }),
          );
          yield* recovery.reconcile("startup");
          assert.equal(reads, 6);
          const { thread, runs } = yield* read;
          assert.equal(thread.title, "Renamed 5");
          assert.deepInclude(runs[0], { status: "queued", heldByRestart: "maybe-received" });
        }).pipe(Effect.provide(server()));
      }),
    ),
  );

  live(
    "keeps an acknowledged turn completed before its run finalizes out of the held queue",
    scoped(
      Effect.gen(function* () {
        const { server, start, sent } = yield* setUp;
        yield* Effect.gen(function* () {
          yield* create;
          yield* send("First");
          const now = yield* DateTime.now;
          yield* storeRunning({ status: "completed", completedAt: now, promptAcknowledged: true });
        }).pipe(Effect.provide(server()));
        assert.isFalse((yield* start()).runs.some((run) => run.queueHeld === true));
        assert.deepEqual(yield* sent, []);
      }),
    ),
  );

  live(
    "leaves other restart-held messages held when sending one",
    scoped(
      Effect.gen(function* () {
        const { server, start, sent } = yield* setUp;
        yield* Effect.gen(function* () {
          yield* create;
          yield* send("First");
          yield* storeRunning({});
          yield* send("Second", { dispatchMode: { type: "queue_after_active" } });
        }).pipe(Effect.provide(server()));
        const held = yield* start();
        assert.deepEqual(
          held.runs.map((run) => run.heldByRestart),
          ["maybe-received", "not-sent"],
        );
        yield* Effect.gen(function* () {
          const press = (index: number) =>
            dispatch({
              type: "queued-run.start",
              commandId: CommandId.make(`restart-resend:send-first:${index}`),
              threadId,
              runId: held.runs[0]!.id,
            });
          yield* press(1);
          assert.equal((yield* press(2).pipe(Effect.exit))._tag, "Failure");
          yield* settle;
        }).pipe(Effect.provide(server({ worker: true })));
        assert.deepEqual(yield* sent, ["First"]);
        assert.deepInclude((yield* start()).runs[1], {
          status: "queued",
          queueHeld: true,
          heldByRestart: "not-sent",
        });
      }),
    ),
  );

  live(
    "goes out through Resume only if it certainly never arrived",
    scoped(
      Effect.gen(function* () {
        const { server, start, sent } = yield* setUp;
        yield* Effect.gen(function* () {
          yield* create;
          yield* send("First");
          yield* storeRunning({});
          yield* send("Second", { dispatchMode: { type: "queue_after_active" } });
        }).pipe(Effect.provide(server()));
        const held = yield* start();
        assert.deepEqual(
          held.runs.map((run) => run.heldByRestart),
          ["maybe-received", "not-sent"],
        );
        const first = held.runs[0]!;
        yield* Effect.gen(function* () {
          const resume = (press: number) =>
            dispatch({
              type: "queue.resume",
              commandId: CommandId.make(`restart-resend:resume:${press}`),
              threadId,
            }).pipe(Effect.andThen(settle));
          yield* resume(1);
          assert.deepEqual(yield* sent, ["Second"]);
          // An older client may still offer Resume when nothing but the doubtful message waits.
          yield* resume(2);
          assert.deepEqual(yield* sent, ["Second"]);
          assert.deepEqual(
            (yield* read).runs.find((run) => run.id === first.id),
            first,
          );
          yield* dispatch({
            type: "queued-run.start",
            commandId: CommandId.make("restart-resend:send-doubtful"),
            threadId,
            runId: first.id,
          });
          yield* settle;
          assert.deepEqual(yield* sent, ["Second", "First"]);
        }).pipe(Effect.provide(server({ worker: true })));
      }),
    ),
  );

  live(
    "never steers a held message into the turn that Send now starts for another",
    scoped(
      Effect.gen(function* () {
        const { server, start } = yield* setUp;
        const turnOpen = yield* Deferred.make<void>();
        yield* Effect.gen(function* () {
          yield* create;
          yield* send("First");
          const targetRunId = (yield* read).runs[0]!.id;
          // Too early to steer, so both wait for the first turn to open.
          yield* send("Second", { dispatchMode: { type: "steer_active", targetRunId } });
          yield* send("Third", { dispatchMode: { type: "steer_active", targetRunId } });
        }).pipe(Effect.provide(server()));
        const [first, second, third] = (yield* start()).runs;
        assert.equal(second!.heldByRestart, "not-sent");
        assert.equal(second!.steerWhenReadyRunId, first!.id);
        yield* Effect.gen(function* () {
          const events = yield* EventSink.EventSinkV2;
          // Steers go in order, so once the released third one is in, the second had its turn.
          const { heldByRestart: _, ...released } = third!;
          yield* events.write({
            events: [
              {
                id: EventId.make("restart-resend:release-third"),
                type: "run.updated",
                threadId,
                runId: third!.id,
                occurredAt: yield* DateTime.now,
                payload: { ...released, queueHeld: false },
              },
            ],
          });
          const afterSequence = yield* events.latestSequence();
          yield* dispatch({
            type: "queued-run.start",
            commandId: CommandId.make("restart-resend:send-first"),
            threadId,
            runId: first!.id,
          });
          yield* events.stream({ afterSequence }).pipe(
            Stream.filter(
              ({ event }) =>
                event.type === "run.updated" &&
                event.payload.id === third!.id &&
                event.payload.status !== "queued",
            ),
            Stream.runHead,
          );
          assert.deepEqual(
            (yield* read).runs.find((run) => run.id === second!.id),
            second,
          );
        }).pipe(Effect.provide(server({ worker: true, holdFirstTurn: turnOpen })));
      }),
    ),
  );

  live(
    "is neither removed nor sent by a device that has not seen its latest edit",
    scoped(
      Effect.gen(function* () {
        const { server, start, sent } = yield* setUp;
        yield* Effect.gen(function* () {
          yield* create;
          yield* send("Old text");
          yield* storeRunning({});
        }).pipe(Effect.provide(server()));
        const held = yield* start();
        const runId = held.runs[0]!.id;
        const seen = { threadId, runId, expectedMessageUpdatedAt: held.messages[0]!.updatedAt };
        yield* Effect.gen(function* () {
          yield* dispatch({
            type: "queued-run.edit",
            commandId: CommandId.make("restart-resend:edit"),
            threadId,
            runId,
            text: "New text",
            byUser: true,
          });
          const edited = yield* read;
          for (const type of ["queued-run.cancel", "queued-run.start"] as const) {
            const refused = yield* dispatch({
              type,
              commandId: CommandId.make(`restart-resend:stale:${type}`),
              ...seen,
            }).pipe(
              Effect.match({
                onFailure: userFacingDispatchErrorMessage,
                onSuccess: () => "accepted",
              }),
            );
            assert.equal(
              refused,
              "This message was edited in the meantime. Check the new text, then try again.",
            );
          }
          assert.deepEqual(yield* read, edited);
          yield* dispatch({
            type: "queued-run.start",
            commandId: CommandId.make("restart-resend:send-seen"),
            ...seen,
            expectedMessageUpdatedAt: edited.messages[0]!.updatedAt,
          });
          yield* settle;
          assert.deepEqual(yield* sent, ["New text"]);
        }).pipe(Effect.provide(server({ worker: true })));
      }),
    ),
  );

  live(
    "is not steered into a running turn by a device that has not seen its latest edit",
    scoped(
      Effect.gen(function* () {
        const { server } = yield* setUp;
        yield* Effect.gen(function* () {
          yield* create;
          yield* send("First");
          yield* send("Old text", { dispatchMode: { type: "queue_after_active" } });
          const before = yield* read;
          const [active, queued] = before.runs;
          yield* dispatch({
            type: "queued-run.edit",
            commandId: CommandId.make("restart-resend:edit-queued"),
            threadId,
            runId: queued!.id,
            text: "New text",
            byUser: true,
          });
          const promote = (press: string, expectedMessageUpdatedAt: DateTime.Utc) =>
            dispatch({
              type: "queued-message.promote-to-steer",
              commandId: CommandId.make(`restart-resend:promote:${press}`),
              threadId,
              queuedRunId: queued!.id,
              targetRunId: active!.id,
              byUser: true,
              expectedMessageUpdatedAt,
            });
          const updatedAt = (projection: typeof before) =>
            projection.messages.find((message) => message.id === queued!.userMessageId)!.updatedAt;
          assert.equal(
            (yield* promote("stale", updatedAt(before)).pipe(Effect.exit))._tag,
            "Failure",
          );
          assert.isUndefined((yield* read).runs[1]?.steerWhenReadyRunId);
          yield* promote("seen", updatedAt(yield* read));
          assert.equal((yield* read).runs[1]?.steerWhenReadyRunId, active!.id);
        }).pipe(Effect.provide(server()));
      }),
    ),
  );

  for (const cut of ["before the prompt went out", "before the agent read it"] as const)
    live(
      `brings the chat replay after a compaction again when a restart cut the turn ${cut}`,
      scoped(
        Effect.gen(function* () {
          const { server, start, sent } = yield* setUp;
          const settings: Settings = {
            continueThreadsAfterServerUpdate: true,
            chatReplayTokens: 5_000,
          };
          yield* Effect.gen(function* () {
            yield* create;
            yield* send("First");
            yield* settle;
            const { runs } = yield* read;
            const run = runs[0]!;
            const now = yield* DateTime.now;
            yield* (yield* EventSink.EventSinkV2).write({
              events: [
                {
                  id: EventId.make("restart-resend:compaction"),
                  type: "turn-item.updated",
                  threadId,
                  runId: run.id,
                  nodeId: run.rootNodeId!,
                  occurredAt: now,
                  payload: {
                    id: TurnItemId.make("restart-resend:compaction"),
                    threadId,
                    runId: run.id,
                    nodeId: run.rootNodeId,
                    providerThreadId: run.providerThreadId,
                    providerTurnId: null,
                    nativeItemRef: null,
                    parentItemId: null,
                    ordinal: 1_000,
                    status: "completed",
                    title: null,
                    startedAt: now,
                    completedAt: now,
                    updatedAt: now,
                    type: "compaction",
                    driver: ProviderDriverKind.make("claudeAgent"),
                  },
                },
              ],
            });
          }).pipe(Effect.provide(server({ worker: true, settings })));
          yield* Effect.gen(function* () {
            yield* send("Second");
            yield* cut === "before the agent read it" ? storeRunning({ ordinal: 2 }) : claimStart;
          }).pipe(Effect.provide(server({ settings })));

          const { runs } = yield* start(settings);
          yield* Effect.gen(function* () {
            if (cut === "before the agent read it") {
              assert.equal(runs[1]!.heldByRestart, "maybe-received");
              assert.lengthOf(yield* sent, 1);
              yield* dispatch({
                type: "queued-run.start",
                commandId: CommandId.make("restart-resend:send-now-replay"),
                threadId,
                runId: runs[1]!.id,
              });
              yield* settle;
            }
            yield* send("Third");
            yield* settle;
          }).pipe(Effect.provide(server({ worker: true, settings })));
          const prompts = yield* sent;
          assert.deepEqual(
            prompts.map((text) => [text.split("\n").at(-1), text.includes("<weave_chat_replay>")]),
            [
              ["First", false],
              ["Second", true],
              ["Third", false],
            ],
          );
        }),
      ),
    );

  live(
    "leaves the cut turn its reported use once, and starts a turn of its own on Send now",
    scoped(
      Effect.gen(function* () {
        const { server, start, sent } = yield* setUp;
        yield* Effect.gen(function* () {
          yield* create;
          yield* send("First");
          yield* storeRunning({
            nativeTurnRef: {
              driver: ProviderDriverKind.make("claudeAgent"),
              nativeId: "restart-resend:cut",
              strength: "strong",
            },
            tokenUsage: {
              usedTokens: 1_030,
              inputTokens: 1_000,
              cachedInputTokens: 200,
              outputTokens: 30,
              updatedAt: "2026-12-27T00:00:00.000Z",
            },
          });
        }).pipe(Effect.provide(server()));
        const totals = (projection: Effect.Success<typeof read>) =>
          projection.providerTurns.map(({ status, turnTokenUsage: usage }) => [
            status,
            usage?.usageStatus,
            usage?.inputTokens,
            usage?.outputTokens,
          ]);
        const cut = ["cancelled", "partial", 1_000, 30] as const;

        const held = yield* start();
        assert.equal(held.runs[0]!.heldByRestart, "maybe-received");
        assert.deepEqual(totals(held), [[...cut]]);
        assert.deepEqual(totals(yield* start()), [[...cut]]);

        yield* Effect.gen(function* () {
          yield* dispatch({
            type: "queued-run.start",
            commandId: CommandId.make("restart-resend:send-now-after-use"),
            threadId,
            runId: held.runs[0]!.id,
          });
          yield* settle;
          const after = yield* read;
          assert.equal(after.runs[0]!.status, "completed");
          assert.equal(after.providerTurns.length, 2);
          assert.deepEqual(totals(after)[0], [...cut]);
        }).pipe(Effect.provide(server({ worker: true })));
        assert.deepEqual(yield* sent, ["First"]);
      }),
    ),
  );

  live(
    "offers Retry when a restart cut the workspace setup, and goes out once",
    scoped(
      Effect.gen(function* () {
        const { server, start, sent } = yield* setUp;
        const prepare = (type: "prepared-run.retry" | "prepared-run.release", id: string) =>
          Effect.gen(function* () {
            const run = (yield* read).runs[0]!;
            return yield* dispatch({
              type,
              commandId: CommandId.make(`restart-resend:${id}`),
              threadId,
              runId: run.id,
            });
          });
        yield* Effect.gen(function* () {
          yield* create;
          yield* send("First", {
            dispatchMode: {
              type: "defer_start",
              workspaceStrategy: { type: "worktree", baseRef: "main" },
            },
          });
          yield* send("Later", { dispatchMode: { type: "queue_after_active" } });
        }).pipe(Effect.provide(server()));

        const cut = yield* start();
        assert.deepEqual(
          cut.runs.map((run) => [run.userMessageId, run.status, run.queueHeld ?? false]),
          [
            [MessageId.make("restart-resend:First"), "failed", false],
            [MessageId.make("restart-resend:Later"), "queued", true],
          ],
        );
        assert.isTrue(
          workspacePreparationRetryRunIds(cut.runs, cut.turnItems).has(cut.runs[0]!.id),
        );
        // No agent ever ran, so there is no turn that could get totals.
        assert.deepEqual(cut.providerTurns, []);
        assert.deepEqual(yield* sent, []);

        // A second restart cuts the retry as well.
        yield* prepare("prepared-run.retry", "retry-1").pipe(Effect.provide(server()));
        const cutAgain = yield* start();
        assert.equal(cutAgain.runs[0]!.status, "failed");
        assert.isTrue(
          workspacePreparationRetryRunIds(cutAgain.runs, cutAgain.turnItems).has(
            cutAgain.runs[0]!.id,
          ),
        );
        assert.deepEqual(yield* sent, []);

        yield* Effect.gen(function* () {
          yield* prepare("prepared-run.retry", "retry-2");
          const refused = yield* Effect.exit(prepare("prepared-run.retry", "retry-3"));
          assert.equal(refused._tag, "Failure");
          yield* dispatch({
            type: "thread.metadata.update",
            commandId: CommandId.make("restart-resend:worktree"),
            threadId,
            branch: "weave/0123abcd",
            worktreePath: "/worktrees/restart-resend",
            workspaceChange: "preparation",
          });
          yield* prepare("prepared-run.release", "release");
          yield* settle;
        }).pipe(Effect.provide(server({ worker: true })));
        yield* start();
        // The test provider cannot resume, so the later message arrives with a handoff before it.
        assert.deepEqual(
          (yield* sent).map((text) => text.split("\n").at(-1)),
          ["First", "Later"],
        );
      }),
    ),
  );

  live(
    "waits for Retry when the shutdown is recorded while the finished setup lets it go",
    scoped(
      Effect.gen(function* () {
        const { server, start, recover, sent } = yield* setUp;
        const stopBeforeCommit = yield* Ref.make(false);
        yield* Effect.gen(function* () {
          yield* create;
          yield* send("First", {
            dispatchMode: {
              type: "defer_start",
              workspaceStrategy: { type: "worktree", baseRef: "main" },
            },
          });
          const run = (yield* read).runs[0]!;
          yield* Ref.set(stopBeforeCommit, true);
          const released = yield* Effect.exit(
            dispatch({
              type: "prepared-run.release",
              commandId: CommandId.make("restart-resend:late-release"),
              threadId,
              runId: run.id,
            }),
          );
          assert.isFalse(yield* Ref.get(stopBeforeCommit));
          assert.equal(released._tag, "Failure");
        }).pipe(
          Effect.provide(
            server({
              wrapProjectionStore: (store) => ({
                ...store,
                getThreadRecords: (...input) =>
                  store.getThreadRecords(...input).pipe(
                    Effect.tap(() =>
                      Effect.gen(function* () {
                        if (!(yield* Ref.getAndSet(stopBeforeCommit, false))) return;
                        yield* recover("shutdown").pipe(Effect.provide(server()), Effect.orDie);
                      }),
                    ),
                  ),
              }),
            }),
          ),
        );
        const { runs, turnItems } = yield* start();
        assert.isTrue(workspacePreparationRetryRunIds(runs, turnItems).has(runs[0]!.id));
        assert.deepEqual(yield* sent, []);
      }),
    ),
  );

  live(
    "is let out neither by a workspace setup that is tried again nor by an agent",
    scoped(
      Effect.gen(function* () {
        const { server, start } = yield* setUp;
        yield* Effect.gen(function* () {
          yield* create;
          yield* send("First");
          yield* storeRunning({});
        }).pipe(Effect.provide(server()));
        const held = (yield* start()).runs[0]!;
        assert.equal(held.heldByRestart, "maybe-received");
        yield* Effect.gen(function* () {
          yield* send("Prepare", {
            dispatchMode: {
              type: "defer_start",
              workspaceStrategy: { type: "worktree", baseRef: "main" },
            },
          });
          const run = (yield* read).runs.at(-1)!;
          assert.equal(run.status, "preparing");
          yield* dispatch({
            type: "prepared-run.fail",
            commandId: CommandId.make("restart-resend:prepare-fail"),
            threadId,
            runId: run.id,
            failure: {
              class: "validation_error",
              message: "Fetch failed",
              code: null,
              retryable: true,
            },
          });
          yield* dispatch({
            type: "prepared-run.retry",
            commandId: CommandId.make("restart-resend:prepare-retry"),
            threadId,
            runId: run.id,
          });
          const promoted = yield* dispatch({
            type: "queued-message.promote-to-steer",
            commandId: CommandId.make("restart-resend:agent-promotes"),
            threadId,
            queuedRunId: held.id,
            targetRunId: run.id,
          }).pipe(
            Effect.match({
              onFailure: userFacingDispatchErrorMessage,
              onSuccess: () => "accepted",
            }),
          );
          assert.equal(
            promoted,
            "The agent may have received this message already, so only the user can send it again.",
          );
          assert.deepEqual(
            (yield* read).runs.find((candidate) => candidate.id === held.id),
            held,
          );
        }).pipe(Effect.provide(server()));
      }),
    ),
  );

  live(
    "goes out once after an orderly shutdown, with its attachment and model",
    scoped(
      Effect.gen(function* () {
        const { server, recover, start, prompts } = yield* setUp;
        yield* Effect.gen(function* () {
          yield* create;
          yield* send("Fix the export", { attachments: [attachment], modelSelection: model });
          yield* claimStart;
          yield* recover("shutdown");
          const stopped = (yield* read).runs[0]!;
          assert.deepInclude(stopped, { status: "starting", startedAt: null });
          assert.isUndefined(stopped.queueHeld);
        }).pipe(Effect.provide(server()));

        assert.equal((yield* start()).runs[0]?.status, "completed");
        yield* start();
        const sent = yield* prompts;
        assert.lengthOf(sent, 1);
        assert.equal(sent[0]!.text, "Fix the export");
        assert.equal(sent[0]!.modelSelection.model, "claude-chosen");
        assert.deepEqual(
          sent[0]!.attachments.map(({ id }) => id),
          [attachment.id],
        );
      }),
    ),
  );

  live(
    "goes out once after a crash, also when more restarts cut the resend",
    scoped(
      Effect.gen(function* () {
        const { server, recover, start, sent } = yield* setUp;
        yield* Effect.gen(function* () {
          yield* create;
          yield* send("Fix the export");
          yield* claimStart;
        }).pipe(Effect.provide(server()));
        for (const claimed of [false, true, true]) {
          yield* recover("startup").pipe(
            Effect.andThen(claimed ? claimStart : Effect.void),
            Effect.provide(server()),
          );
        }
        assert.deepEqual(yield* sent, []);
        assert.equal((yield* start()).runs[0]?.status, "completed");
        yield* start();
        assert.deepEqual(yield* sent, ["Fix the export"]);
      }),
    ),
  );

  live(
    "is held after three resends that a restart cut",
    scoped(
      Effect.gen(function* () {
        const { server, recover, start, sent } = yield* setUp;
        yield* create.pipe(
          Effect.andThen(send("Fix the export")),
          Effect.andThen(claimStart),
          Effect.provide(server()),
        );
        for (let resend = 0; resend < 3; resend += 1) {
          yield* recover("startup").pipe(Effect.andThen(claimStart), Effect.provide(server()));
        }
        assert.deepInclude((yield* start()).runs[0], {
          status: "queued",
          queueHeld: true,
          heldByRestart: "not-sent",
        });
        assert.deepEqual(yield* sent, []);
      }),
    ),
  );

  for (const { why, prepare, settings } of [
    {
      why: "another message waits",
      prepare: send("Then the import", { dispatchMode: { type: "queue_after_active" } }),
    },
    { why: "the setting is off", settings: { continueThreadsAfterServerUpdate: false } },
    {
      why: "the setting is off for its project",
      settings: {
        projectSettingsOverrides: { [projectId]: { continueThreadsAfterServerUpdate: false } },
      },
    },
    {
      why: "its provider was switched off",
      settings: {
        projectSettingsOverrides: {
          [projectId]: {
            providerInstances: { [CLAUDE_MODEL_SELECTION.instanceId]: { enabled: false } },
          },
        },
      },
    },
  ] as ReadonlyArray<{
    readonly why: string;
    readonly prepare?: ReturnType<typeof send>;
    readonly settings?: Settings;
  }>) {
    for (const trigger of ["crash", "shutdown"] as const) {
      live(
        `is held after a ${trigger} when ${why}`,
        scoped(
          Effect.gen(function* () {
            const { server, recover, start, sent } = yield* setUp;
            yield* Effect.gen(function* () {
              yield* create;
              yield* send("Fix the export");
              if (prepare) yield* prepare;
              if (trigger === "shutdown") yield* recover("shutdown");
            }).pipe(Effect.provide(server(settings ? { settings } : {})));
            const { runs } = yield* start(settings);
            assert.isTrue(
              runs.every(
                (run) =>
                  run.status === "queued" &&
                  run.queueHeld === true &&
                  run.heldByRestart === "not-sent",
              ),
            );
            assert.deepEqual(yield* sent, []);
          }),
        ),
      );
    }
  }

  live(
    "stays unsent when the user pressed Stop before the restart",
    scoped(
      Effect.gen(function* () {
        const { server, start, sent } = yield* setUp;
        yield* Effect.gen(function* () {
          yield* create;
          yield* send("Fix the export");
          yield* dispatch({
            type: "thread.stop",
            commandId: CommandId.make("restart-resend:stop"),
            threadId,
          });
        }).pipe(Effect.provide(server()));
        yield* start();
        yield* start();
        assert.deepEqual(yield* sent, []);
      }),
    ),
  );

  for (const [why, turn] of [
    ["no turn was recorded", undefined],
    ["a turn was recorded without a sign of the agent", {}],
  ] as const) {
    live(
      `is held as maybe received when ${why}, and goes out once on Send now`,
      scoped(
        Effect.gen(function* () {
          const { server, start, sent } = yield* setUp;
          yield* Effect.gen(function* () {
            yield* create;
            yield* send("Fix the export");
            yield* storeRunning(turn);
          }).pipe(Effect.provide(server()));
          const held = yield* start();
          assert.deepInclude(held.runs[0], {
            status: "queued",
            queueHeld: true,
            heldByRestart: "maybe-received",
          });
          assert.lengthOf(held.runs, 1);
          assert.isFalse(held.providerTurns.some((row) => row.status === "running"));
          yield* start();
          assert.deepEqual(yield* sent, []);

          yield* Effect.gen(function* () {
            yield* dispatch({
              type: "queued-run.start",
              commandId: CommandId.make("restart-resend:send-now"),
              threadId,
              runId: held.runs[0]!.id,
            });
            yield* waitForIdle(threadId);
          }).pipe(Effect.provide(server({ worker: true })));
          const done = (yield* start()).runs[0]!;
          assert.equal(done.status, "completed");
          assert.isUndefined(done.heldByRestart);
          assert.deepEqual(yield* sent, ["Fix the export"]);
        }),
      ),
    );
  }

  for (const [sign, turn, output] of [
    ["the provider acknowledged it", { promptAcknowledged: true }, undefined],
    ["the agent was thinking", {}, "reasoning"],
  ] as const) {
    live(
      `is not held or sent again when ${sign}`,
      scoped(
        Effect.gen(function* () {
          const { server, start, sent } = yield* setUp;
          yield* Effect.gen(function* () {
            yield* create;
            yield* send("Fix the export");
            yield* storeRunning(turn, output);
          }).pipe(Effect.provide(server()));
          assert.equal((yield* start()).runs[0]?.status, "cancelled");
          assert.notInclude(yield* sent, "Fix the export");
        }),
      ),
    );
  }

  live(
    "keeps turn and checkpoint numbers right through Send now and a rewind to before it",
    scoped(
      Effect.gen(function* () {
        const { server, start, sent } = yield* setUp;
        yield* create.pipe(
          Effect.andThen(send("First")),
          Effect.andThen(settle),
          Effect.provide(server({ worker: true })),
        );
        yield* Effect.gen(function* () {
          yield* send("Second");
          yield* storeRunning({ ordinal: 2 });
        }).pipe(Effect.provide(server()));
        const held = yield* start();
        yield* Effect.gen(function* () {
          yield* dispatch({
            type: "queued-run.start",
            commandId: CommandId.make("restart-resend:send-second"),
            threadId,
            runId: held.runs[1]!.id,
          });
          yield* settle;
          const done = yield* read;
          assert.deepEqual(
            done.runs.map((run) => [run.ordinal, run.status, run.checkpointId !== null]),
            [
              [1, "completed", true],
              [2, "completed", true],
            ],
          );
          assert.deepEqual(done.providerTurns.map((turn) => [turn.ordinal, turn.status]).sort(), [
            [1, "completed"],
            [2, "cancelled"],
            [3, "completed"],
          ]);
          assert.deepEqual(
            done.checkpoints.map((checkpoint) => checkpoint.appRunOrdinal).sort(),
            [...new Set(done.checkpoints.map((checkpoint) => checkpoint.appRunOrdinal))].sort(),
          );
          const before = done.checkpoints.find((checkpoint) => checkpoint.appRunOrdinal === 1)!;
          yield* dispatch({
            type: "checkpoint.rollback",
            commandId: CommandId.make("restart-resend:rewind"),
            threadId,
            checkpointId: before.id,
            scopeId: before.scopeId,
            restoreFiles: false,
          });
          yield* settle;
          const rewound = yield* read;
          assert.isNull(rewound.thread.rollbackFailure ?? null);
          assert.deepEqual(
            rewound.runs.map((run) => run.status),
            ["completed", "rolled_back"],
          );
          yield* send("Third");
          yield* settle;
          assert.deepEqual(
            (yield* read).runs.map((run) => [run.ordinal, run.status]),
            [
              [1, "completed"],
              [2, "rolled_back"],
              [3, "completed"],
            ],
          );
        }).pipe(Effect.provide(server({ worker: true })));
        assert.deepEqual(yield* sent, ["First", "Second", "Third"]);
      }),
    ),
  );

  for (const [name, received] of [
    ["resent by itself", false],
    ["sent by hand", true],
  ] as const) {
    live(
      `meets no older checkpoint capture when ${name}, so the next message goes out`,
      scoped(
        Effect.gen(function* () {
          const { server, start, sent } = yield* setUp;
          const captures = SqlClient.SqlClient.use(
            (sql) => sql<{ readonly status: string }>`
              SELECT status FROM orchestration_v2_effect_outbox
              WHERE effect_type = 'checkpoint.capture'`,
          ).pipe(Effect.map((rows) => rows.map((row) => row.status)));
          // The cut server's turn ends late, with the write that stores its capture.
          const oldTurnEnds = yield* Effect.gen(function* () {
            yield* create;
            yield* send("First");
            if (received) yield* storeRunning({});
            const run = (yield* read).runs[0]!;
            const scope = (yield* read).checkpointScopes[0]!;
            return EventSink.EventSinkV2.use((events) =>
              Effect.gen(function* () {
                const now = yield* DateTime.now;
                return yield* events.writeIfRunCurrent({
                  threadId,
                  runId: run.id,
                  activeAttemptId: run.activeAttemptId!,
                  expectedStatus: "running",
                  events: [
                    {
                      id: EventId.make("restart-resend:late-end"),
                      type: "run.updated",
                      threadId,
                      runId: run.id,
                      occurredAt: now,
                      payload: {
                        ...run,
                        status: "completed",
                        completedAt: now,
                        checkpointPending: true,
                      },
                    },
                  ],
                  effects: [
                    {
                      id: `effect:checkpoint.capture:${run.id}`,
                      commandId: CommandId.make(`command:effect:checkpoint.capture:${run.id}`),
                      threadId,
                      request: { type: "checkpoint.capture", runId: run.id, scopeId: scope.id },
                    },
                  ],
                });
              }),
            );
          }).pipe(Effect.provide(server()));
          yield* Effect.gen(function* () {
            yield* ProviderRuntimeRecovery.ProviderRuntimeRecoveryService.use((recovery) =>
              recovery.reconcile("startup"),
            );
            assert.isFalse((yield* oldTurnEnds).committed);
            assert.deepEqual(yield* captures, []);
          }).pipe(Effect.provide(server()));
          const restarted = yield* start();
          yield* Effect.gen(function* () {
            if (received) {
              yield* dispatch({
                type: "queued-run.start",
                commandId: CommandId.make("restart-resend:send-held"),
                threadId,
                runId: restarted.runs[0]!.id,
              });
            }
            yield* send("Second", { dispatchMode: { type: "queue_after_active" } });
            yield* settle;
            assert.deepEqual(yield* sent, ["First", "Second"]);
            assert.deepEqual(
              (yield* read).runs.map((run) => [
                run.status,
                run.checkpointPending ?? false,
                run.checkpointId !== null,
              ]),
              [
                ["completed", false, true],
                ["completed", false, true],
              ],
            );
            assert.deepEqual(yield* captures, ["succeeded", "succeeded"]);
          }).pipe(Effect.provide(server({ worker: true })));
        }),
      ),
    );
  }

  live(
    "never sends a turn again that ended before its checkpoint was taken",
    scoped(
      Effect.gen(function* () {
        const { server, start, sent } = yield* setUp;
        // Without a worker the turn ends, and the process dies during its capture.
        yield* Effect.gen(function* () {
          yield* create;
          yield* send("First");
          const runId = (yield* read).runs[0]!.id;
          yield* ProviderTurnStartService.ProviderTurnStartServiceV2.use((turns) =>
            turns.start({ threadId, runId }),
          );
          yield* EventSink.EventSinkV2.use((events) =>
            events.stream({ afterSequence: 0 }).pipe(
              Stream.filter(
                ({ event }) => event.type === "run.updated" && event.payload.status === "completed",
              ),
              Stream.runHead,
            ),
          );
          assert.isTrue((yield* read).runs[0]?.checkpointPending);
          yield* SqlClient.SqlClient.use(
            (sql) => sql`UPDATE orchestration_v2_effect_outbox
              SET status = CASE effect_type WHEN 'checkpoint.capture' THEN 'running' ELSE 'succeeded' END
              WHERE status = 'pending'`,
          );
        }).pipe(Effect.provide(server()));
        const [run] = (yield* start()).runs;
        assert.equal(run?.status, "completed");
        assert.isUndefined(run?.checkpointPending);
        yield* send("Second").pipe(
          Effect.andThen(settle),
          Effect.provide(server({ worker: true })),
        );
        assert.deepEqual(yield* sent, ["First", "Second"]);
      }),
    ),
  );

  live(
    "stays held when an agent writes to the thread",
    scoped(
      Effect.gen(function* () {
        const { server, start, sent } = yield* setUp;
        yield* Effect.gen(function* () {
          yield* create;
          yield* send("First");
          yield* settle;
          // A stopping server interrupts the turn, after which ordinary sends release the queue.
          const last = (yield* read).runs[0]!;
          yield* (yield* EventSink.EventSinkV2).write({
            events: [
              {
                id: EventId.make("restart-resend:interrupted-turn"),
                type: "run.updated",
                threadId,
                runId: last.id,
                occurredAt: yield* DateTime.now,
                payload: { ...last, status: "interrupted" },
              },
            ],
          });
        }).pipe(Effect.provide(server({ worker: true })));
        yield* Effect.gen(function* () {
          yield* send("Second");
          yield* storeRunning({ ordinal: 2 });
        }).pipe(Effect.provide(server()));
        yield* start();
        yield* Effect.gen(function* () {
          yield* send("Report", { createdBy: "agent", creationSource: "mcp" });
          yield* waitForIdle(threadId);
        }).pipe(Effect.provide(server({ worker: true })));
        assert.deepEqual(yield* sent, ["First", "Report"]);
      }),
    ),
  );

  live(
    "stays held when the user writes another message, and goes out once on its own button",
    scoped(
      Effect.gen(function* () {
        const { server, start, sent } = yield* setUp;
        yield* Effect.gen(function* () {
          yield* create;
          yield* send("First");
          yield* storeRunning({});
        }).pipe(Effect.provide(server()));
        const waiting = (yield* start()).runs[0]!;
        yield* Effect.gen(function* () {
          yield* send("Second");
          // One sent while that turn runs follows it, also past the held message.
          yield* send("Third", { dispatchMode: { type: "queue_after_active" } });
          yield* settle;
          assert.deepEqual(yield* sent, ["Second", "Third"]);
          const { runs } = yield* read;
          assert.deepInclude(
            runs.find((run) => run.id === waiting.id),
            { status: "queued", queueHeld: true, heldByRestart: "maybe-received" },
          );
          yield* dispatch({
            type: "queued-run.start",
            commandId: CommandId.make("restart-resend:send-old"),
            threadId,
            runId: waiting.id,
          });
          yield* settle;
          assert.deepEqual(yield* sent, ["Second", "Third", "First"]);
          const { visibleTurnItems } = yield* read;
          assert.deepEqual(
            visibleTurnItems.flatMap(({ item }) =>
              item.type === "user_message" ? [item.text] : [],
            ),
            ["Second", "Third", "First"],
          );
        }).pipe(Effect.provide(server({ worker: true })));
        yield* start();
        assert.lengthOf(yield* sent, 3);
      }),
    ),
  );

  /** Steers a message into the first turn, and crashes before the provider confirmed the prompt. */
  const steerThenCrashUnconfirmed = Effect.fnUntraced(function* (
    server: Effect.Success<typeof setUp>["server"],
    message: Parameters<typeof send>,
  ) {
    const holdFirstTurn = yield* Deferred.make<void>();
    yield* Effect.gen(function* () {
      yield* create;
      yield* send("First");
      yield* Deferred.await(holdFirstTurn);
      yield* (yield* EventSink.EventSinkV2).stream({ afterSequence: 0 }).pipe(
        Stream.filter(
          ({ event }) =>
            event.type === "turn-item.updated" && event.payload.type === "dynamic_tool",
        ),
        Stream.runHead,
      );
      const targetRunId = (yield* read).runs[0]!.id;
      yield* send(message[0], {
        dispatchMode: { type: "steer_active", targetRunId },
        ...message[1],
      });
      yield* settled("provider-turn.steer");
    }).pipe(Effect.provide(server({ worker: true, holdFirstTurn })));
    // The process is gone: put back what only a crash leaves behind.
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE orchestration_v2_projection_provider_sessions
        SET status = 'ready', payload_json = json_set(payload_json, '$.status', 'ready')`;
      yield* sql`UPDATE orchestration_v2_projection_provider_threads
        SET status = 'active', payload_json = json_set(payload_json, '$.status', 'active')`;
      yield* sql`UPDATE orchestration_v2_projection_provider_turns
        SET payload_json = json_remove(payload_json, '$.promptAcknowledged')`;
      yield* sql`DELETE FROM orchestration_v2_projection_turn_items WHERE type = 'dynamic_tool'`;
    }).pipe(Effect.provide(server()));
  });

  live(
    "goes out whole when a message with a picture had joined it",
    scoped(
      Effect.gen(function* () {
        const { server, start, prompts } = yield* setUp;
        yield* steerThenCrashUnconfirmed(server, ["Look at this", { attachments: [attachment] }]);
        const held = (yield* start()).runs.filter((run) => run.status === "queued");
        assert.lengthOf(held, 1);
        yield* Effect.gen(function* () {
          const texts = (projection: Effect.Success<typeof read>) =>
            projection.visibleTurnItems.flatMap(({ item }) =>
              item.type === "user_message" ? [item.text] : [],
            );
          // It waits, so the chat shows neither text as sent.
          assert.deepEqual(texts(yield* read), []);
          const edited = yield* dispatch({
            type: "queued-run.edit",
            commandId: CommandId.make("restart-resend:edit-whole"),
            threadId,
            runId: held[0]!.id,
            text: "Only this",
            byUser: true,
          }).pipe(Effect.exit);
          assert.equal(edited._tag, "Failure");
          yield* dispatch({
            type: "queued-run.start",
            commandId: CommandId.make("restart-resend:send-whole"),
            threadId,
            runId: held[0]!.id,
          });
          yield* settle;
          const prompt = (yield* prompts).at(-1);
          assert.match(prompt!.text, /First[^]*Look at this/);
          assert.deepEqual(prompt!.attachments, [attachment]);
          const after = yield* read;
          assert.deepEqual(texts(after), ["First", "Look at this"]);
          assert.isTrue(
            after.turnItems.every(
              (item) => item.type !== "user_message" || item.status === "completed",
            ),
          );
        }).pipe(Effect.provide(server({ worker: true })));
      }),
    ),
  );

  for (const action of ["queued-run.start", "queued-run.cancel"] as const) {
    live(
      `stays one with what the server had put into the same turn: ${action}`,
      scoped(
        Effect.gen(function* () {
          const { server, start, sent } = yield* setUp;
          yield* Effect.gen(function* () {
            yield* create;
            yield* send("Anchor");
            yield* storeRunning({ promptAcknowledged: true });
            const anchor = (yield* read).runs[0]!;
            yield* send("Second", { dispatchMode: { type: "queue_after_active" } });
            yield* send("Third", { dispatchMode: { type: "queue_after_active" } });
            const now = yield* DateTime.now;
            yield* (yield* EventSink.EventSinkV2).write({
              events: [
                {
                  id: EventId.make("restart-resend:anchor-done"),
                  type: "run.updated",
                  threadId,
                  runId: anchor.id,
                  occurredAt: now,
                  payload: { ...anchor, status: "completed", completedAt: now },
                },
              ],
            });
            yield* dispatch({
              type: "queue.resume",
              commandId: CommandId.make("restart-resend:drain"),
              threadId,
            });
          }).pipe(Effect.provide(server()));
          const { runs } = yield* start({ continueThreadsAfterServerUpdate: false });
          const waiting = runs.filter((run) => run.status === "queued");
          assert.deepEqual(
            waiting.map((run) => run.inputMessageIds),
            [["Second", "Third"].map((text) => MessageId.make(`restart-resend:${text}`))],
          );
          yield* Effect.gen(function* () {
            yield* dispatch({
              type: action,
              commandId: CommandId.make("restart-resend:batch"),
              threadId,
              runId: waiting[0]!.id,
            });
            yield* settle;
            const prompts = yield* sent;
            if (action === "queued-run.start") {
              assert.lengthOf(prompts, 1);
              assert.match(prompts[0]!, /Second[^]*Third/);
            } else assert.deepEqual(prompts, []);
            assert.isFalse((yield* read).runs.some((run) => run.status === "queued"));
          }).pipe(Effect.provide(server({ worker: true })));
        }),
      ),
    );
  }

  live(
    "stays held when another held message before it is taken back",
    scoped(
      Effect.gen(function* () {
        const { server, start, sent } = yield* setUp;
        yield* Effect.gen(function* () {
          yield* create;
          yield* send("Fix the export");
          yield* storeRunning({ promptAcknowledged: true });
          const waits = { dispatchMode: { type: "queue_after_active" } } as const;
          yield* send("Check it", { ...waits, createdBy: "system", creationSource: "server" });
          yield* send("And the title?", waits);
        }).pipe(Effect.provide(server()));
        const settings = { continueThreadsAfterServerUpdate: false };
        const [, check, own] = (yield* start(settings)).runs;
        yield* dispatch({
          type: "queued-run.cancel",
          commandId: CommandId.make("restart-resend:drop-check"),
          threadId,
          runId: check!.id,
        }).pipe(Effect.provide(server()));
        const after = yield* start(settings);
        assert.deepEqual(yield* sent, []);
        assert.equal(after.runs.find((run) => run.id === check!.id)?.status, "cancelled");
        assert.deepEqual(
          after.runs.find((run) => run.id === own!.id),
          own,
        );
      }),
    ),
  );

  live(
    "never goes out once the user took it back",
    scoped(
      Effect.gen(function* () {
        const { server, start, sent } = yield* setUp;
        yield* Effect.gen(function* () {
          yield* create;
          yield* send("Fix the export");
          yield* storeRunning();
        }).pipe(Effect.provide(server()));
        const held = yield* start();
        yield* dispatch({
          type: "queued-run.cancel",
          commandId: CommandId.make("restart-resend:take-back"),
          threadId,
          runId: held.runs[0]!.id,
        }).pipe(Effect.provide(server()));
        yield* start();
        assert.deepEqual(yield* sent, []);
      }),
    ),
  );
});

describe("a message that a restart kept from the turn it was sent into", () => {
  for (const delivery of ["never picked up", "started", "unread", "read"] as const) {
    const lost = delivery !== "read";
    live(
      `is ${lost ? "held" : "not held"} when its delivery was ${delivery}, and other messages keep their numbers`,
      scoped(
        Effect.gen(function* () {
          const { server, start, sent } = yield* setUp;
          yield* steerThenCrash(server, delivery);
          const { runs, messages, turnItems } = yield* start();
          const held = runs.filter((run) => run.status === "queued");
          assert.deepEqual(
            held.map((run) => [String(run.userMessageId), run.heldByRestart]),
            lost ? [["restart-resend:Also the import", "maybe-received"]] : [],
          );
          assert.deepEqual(inputs(runs[0]), [
            "First",
            "From a helper",
            ...(lost ? [] : ["Also the import"]),
            "From a helper again",
          ]);
          assert.deepEqual(
            numberedTurnOrigins(
              turnInputMessageIds(runs[0]!, runs)!.map((id) =>
                messages.find((message) => message.id === id)!,
              ),
            ).map(({ index, message }) => [index, message.text]),
            [
              [1, "From a helper"],
              [2, "From a helper again"],
            ],
          );
          assert.isFalse(lacksSteeredMessage(runs[0]!, turnItems));
          // The cut turn goes on first, and the held message waits behind it.
          const prompts = yield* sent;
          assert.lengthOf(prompts, 2);
          assert.include(prompts[1]!, "Continue where you left off");
        }),
      ),
    );
  }

  for (const delivery of ["never picked up", "started", "unread", "read"] as const) {
    const lost = delivery !== "read";
    live(
      `${lost ? "waits for the user" : "is not held"} when an agent wrote it and its delivery was ${delivery}`,
      scoped(
        Effect.gen(function* () {
          const { server, start, sent } = yield* setUp;
          yield* steerThenCrash(server, delivery, undefined, Effect.void, "From a helper");
          const { runs } = yield* start();
          assert.deepEqual(
            runs
              .filter((run) => run.status === "queued")
              .map((run) => [String(run.userMessageId), run.heldByRestart]),
            lost ? [["restart-resend:From a helper", "maybe-received"]] : [],
          );
          assert.deepEqual(inputs(runs[0]), [
            "First",
            ...(lost ? [] : ["From a helper"]),
            "Also the import",
            "From a helper again",
          ]);
          assert.notInclude((yield* sent).slice(1).join(), "From a helper");
        }),
      ),
    );
  }

  live(
    "from an agent goes out once, and only on its own Send now",
    scoped(
      Effect.gen(function* () {
        const { server, recover, start, sent } = yield* setUp;
        yield* steerThenCrash(server, "started", undefined, Effect.void, "From a helper");
        yield* recover("shutdown").pipe(Effect.provide(server()));
        yield* start();
        const waiting = (yield* start()).runs.filter((run) => run.status === "queued");
        assert.lengthOf(waiting, 1);
        const received = sent.pipe(
          Effect.map((prompts) => prompts.filter((text) => text.includes("From a helper"))),
        );
        yield* Effect.gen(function* () {
          const edit = (byUser: boolean) =>
            dispatch({
              type: "queued-run.edit",
              commandId: CommandId.make(`restart-resend:edit-agent:${byUser}`),
              threadId,
              runId: waiting[0]!.id,
              text: byUser ? "The user's words" : "From a helper, corrected",
              byUser,
            }).pipe(Effect.exit);
          assert.equal((yield* edit(true))._tag, "Failure");
          assert.equal((yield* edit(false))._tag, "Success");
          yield* send("Another report", {
            createdBy: "agent",
            creationSource: "mcp",
            origin: agentOrigin,
          });
          yield* settle;
          yield* dispatch({
            type: "queue.resume",
            commandId: CommandId.make("restart-resend:resume-agent"),
            threadId,
          });
          yield* settle;
          assert.deepEqual(yield* received, []);
          yield* dispatch({
            type: "queued-run.start",
            commandId: CommandId.make("restart-resend:send-agent"),
            threadId,
            runId: waiting[0]!.id,
          });
          yield* settle;
        }).pipe(Effect.provide(server({ worker: true })));
        const done = yield* start();
        assert.lengthOf(yield* received, 1);
        assert.equal(done.runs.find((run) => run.id === waiting[0]!.id)?.status, "completed");
        assert.lengthOf(
          done.messages.filter((message) => message.text === "From a helper, corrected"),
          1,
        );
      }),
    ),
  );

  live(
    "stays one held message through more restarts and an agent's message, then goes out once",
    scoped(
      Effect.gen(function* () {
        const { server, recover, start, sent } = yield* setUp;
        yield* steerThenCrash(server, "never picked up");
        yield* recover("shutdown").pipe(Effect.provide(server()));
        yield* start();
        const held = yield* start();
        const waiting = held.runs.filter((run) => run.status === "queued");
        assert.lengthOf(waiting, 1);
        assert.lengthOf(
          held.messages.filter((message) => message.text === "Also the import"),
          1,
        );
        yield* Effect.gen(function* () {
          // A turn that a stopping server interrupted lets ordinary sends release the queue.
          const last = held.runs[0]!;
          yield* (yield* EventSink.EventSinkV2).write({
            events: [
              {
                id: EventId.make("restart-resend:interrupted"),
                type: "run.updated",
                threadId,
                runId: last.id,
                occurredAt: yield* DateTime.now,
                payload: { ...last, status: "interrupted" },
              },
            ],
          });
          yield* send("Report", {
            createdBy: "agent",
            creationSource: "mcp",
            origin: agentOrigin,
          });
          yield* waitForIdle(threadId);
          assert.notInclude(yield* sent, "Also the import");
          yield* dispatch({
            type: "queued-run.start",
            commandId: CommandId.make("restart-resend:send-steer"),
            threadId,
            runId: waiting[0]!.id,
          });
          yield* waitForIdle(threadId);
          yield* (yield* EffectWorker.OrchestrationEffectWorkerV2).drain();
        }).pipe(Effect.provide(server({ worker: true })));
        const done = yield* start();
        assert.lengthOf(
          (yield* sent).filter((text) => text === "Also the import"),
          1,
        );
        assert.equal(done.runs.find((run) => run.id === waiting[0]!.id)?.status, "completed");
        assert.deepEqual(
          done.runs.map((run) => run.ordinal),
          [...new Set(done.runs.map((run) => run.ordinal))].sort((a, b) => a - b),
        );
      }),
    ),
  );

  live(
    "stays with the first prompt when nobody confirmed that one either",
    scoped(
      Effect.gen(function* () {
        const { server, start, sent } = yield* setUp;
        yield* steerThenCrash(
          server,
          "never picked up",
          SqlClient.SqlClient.use((sql) =>
            Effect.gen(function* () {
              yield* sql`UPDATE orchestration_v2_projection_provider_turns
                SET payload_json = json_remove(payload_json, '$.promptAcknowledged')`;
              yield* sql`DELETE FROM orchestration_v2_projection_turn_items
                WHERE type = 'dynamic_tool'`;
            }),
          ),
        );
        const { runs } = yield* start();
        assert.lengthOf(runs, 1);
        assert.deepInclude(runs[0], { status: "queued", heldByRestart: "maybe-received" });
        assert.deepEqual(inputs(runs[0]), [
          "First",
          "From a helper",
          "Also the import",
          "From a helper again",
        ]);
        yield* Effect.gen(function* () {
          yield* dispatch({
            type: "queued-run.start",
            commandId: CommandId.make("restart-resend:send-joined"),
            threadId,
            runId: runs[0]!.id,
          });
          yield* settle;
        }).pipe(Effect.provide(server({ worker: true })));
        const prompts = yield* sent;
        assert.lengthOf(prompts, 2);
        assert.match(
          prompts[1]!,
          /First[^]*From a helper[^]*Also the import[^]*From a helper again/,
        );
      }),
    ),
  );

  live(
    "waits apart from messages the turn did get, with its picture, before what was queued",
    scoped(
      Effect.gen(function* () {
        const { server, start, prompts } = yield* setUp;
        yield* steerThenCrash(
          server,
          "never picked up",
          Effect.gen(function* () {
            const item = (yield* read).turnItems.find(
              (row) => row.type === "user_message" && row.text === "Unread picture",
            )!;
            yield* (yield* EventSink.EventSinkV2).write({
              events: [
                {
                  id: EventId.make("restart-resend:unread-picture"),
                  type: "turn-item.updated",
                  threadId,
                  occurredAt: yield* DateTime.now,
                  payload: { ...item, status: "pending", completedAt: null },
                },
              ],
            });
          }),
          Effect.gen(function* () {
            const targetRunId = (yield* read).runs[0]!.id;
            const steer = { dispatchMode: { type: "steer_active" as const, targetRunId } };
            yield* send("Received", steer);
            yield* send("Unread picture", { ...steer, attachments: [attachment] });
            yield* send("Queued", { dispatchMode: { type: "queue_after_active" } });
          }),
        );
        const { runs } = yield* start();
        const waiting = runs
          .filter((run) => run.status === "queued")
          .sort((a, b) => a.queuePosition! - b.queuePosition!);
        assert.deepEqual(
          waiting.map((run) => [
            run.userMessageId.replace("restart-resend:", ""),
            run.heldByRestart,
          ]),
          [
            ["Also the import", "maybe-received"],
            ["Unread picture", "maybe-received"],
            ["Queued", "not-sent"],
          ],
        );
        assert.include(inputs(runs[0])!, "Received");
        assert.notInclude(inputs(runs[0])!, "Unread picture");
        yield* Effect.gen(function* () {
          yield* dispatch({
            type: "queued-run.start",
            commandId: CommandId.make("restart-resend:send-picture"),
            threadId,
            runId: waiting[1]!.id,
          });
          yield* settle;
          assert.deepEqual((yield* prompts).at(-1)?.attachments, [attachment]);
          assert.deepEqual(
            (yield* read).runs
              .filter((run) => run.status === "queued")
              .map((run) => run.id)
              .sort(),
            [waiting[0]!.id, waiting[2]!.id].sort(),
          );
        }).pipe(Effect.provide(server({ worker: true })));
      }),
    ),
  );

  live(
    "is held too when the turn was to start again with it",
    scoped(
      Effect.gen(function* () {
        const { server, start, sent } = yield* setUp;
        yield* steerThenCrash(
          server,
          "never picked up",
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const projection = yield* read;
            const run = projection.runs[0]!;
            const attempt = projection.attempts[0]!;
            const now = yield* DateTime.now;
            const next = {
              ...attempt,
              id: RunAttemptId.make("restart-resend:attempt-2"),
              attemptOrdinal: 2,
              reason: "steering_restart" as const,
              status: "pending" as const,
              startedAt: null,
            };
            const messageId = MessageId.make("restart-resend:Also the import");
            const scope = { threadId, runId: run.id, occurredAt: now };
            // What a steering restart commits before the turn starts again.
            yield* (yield* EventSink.EventSinkV2).write({
              events: [
                {
                  ...scope,
                  id: EventId.make("restart-resend:superseded"),
                  type: "run-attempt.updated",
                  payload: { ...attempt, status: "superseded", completedAt: now },
                },
                {
                  ...scope,
                  id: EventId.make("restart-resend:next"),
                  type: "run-attempt.created",
                  payload: next,
                },
                {
                  ...scope,
                  id: EventId.make("restart-resend:restarted"),
                  type: "run.updated",
                  payload: {
                    ...run,
                    status: "starting",
                    activeAttemptId: next.id,
                    userMessageId: messageId,
                    inputMessageIds: [messageId],
                  },
                },
              ],
            });
            yield* sql`UPDATE orchestration_v2_effect_outbox
              SET effect_type = 'provider-turn.restart',
                payload_json = json_object(
                  'type', 'provider-turn.restart',
                  'runId', ${run.id},
                  'interruptedAttemptId', ${attempt.id},
                  'providerSessionId', json_extract(payload_json, '$.providerSessionId'),
                  'providerThreadId', json_extract(payload_json, '$.providerThreadId'),
                  'providerTurnId', json_extract(payload_json, '$.providerTurnId'))
              WHERE json_extract(payload_json, '$.messageId') = ${messageId}`;
          }),
        );
        const { runs } = yield* start();
        assert.deepInclude(runs[0], {
          status: "cancelled",
          userMessageId: MessageId.make("restart-resend:First"),
        });
        assert.deepEqual(inputs(runs[0]), ["First", "From a helper", "From a helper again"]);
        assert.deepInclude(runs[1], {
          status: "queued",
          userMessageId: MessageId.make("restart-resend:Also the import"),
          heldByRestart: "maybe-received",
        });
        assert.deepEqual(yield* sent, ["First"]);
      }),
    ),
  );

  live(
    "can be sent and rewound without upsetting the turns around it",
    scoped(
      Effect.gen(function* () {
        const { server, start } = yield* setUp;
        yield* steerThenCrash(server, "started");
        const held = yield* start();
        const waiting = held.runs.find((run) => run.status === "queued")!;
        yield* Effect.gen(function* () {
          yield* dispatch({
            type: "queued-run.start",
            commandId: CommandId.make("restart-resend:send-steer"),
            threadId,
            runId: waiting.id,
          });
          yield* settle;
          const done = yield* read;
          const sentRun = done.runs.find((run) => run.id === waiting.id)!;
          assert.equal(sentRun.status, "completed");
          const before = done.checkpoints
            .filter((checkpoint) => checkpoint.appRunOrdinal! < sentRun.ordinal)
            .at(-1)!;
          yield* dispatch({
            type: "checkpoint.rollback",
            commandId: CommandId.make("restart-resend:rewind-steer"),
            threadId,
            checkpointId: before.id,
            scopeId: before.scopeId,
            restoreFiles: false,
          });
          yield* settle;
          const rewound = yield* read;
          assert.isNull(rewound.thread.rollbackFailure ?? null);
          assert.equal(rewound.runs.find((run) => run.id === waiting.id)?.status, "rolled_back");
          assert.equal(rewound.runs[0]?.status, "cancelled");
          yield* send("Go on");
          yield* settle;
          assert.equal((yield* read).runs.at(-1)?.status, "completed");
        }).pipe(Effect.provide(server({ worker: true })));
      }),
    ),
  );
});
