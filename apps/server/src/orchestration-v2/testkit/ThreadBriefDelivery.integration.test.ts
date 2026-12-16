import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  RunId,
  ThreadId,
  type ThreadBrief,
  TurnItemId,
} from "@weave/contracts";
import * as McpProviderSessions from "@weave/provider-core/server/McpProviderSessions";
import { checkpointWorkspace } from "@weave/provider-testing/replayWorkspace";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";

import * as Decisions from "../../decisions/Decisions.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ThreadRecord from "../../threadRecord/ThreadRecord.ts";
import { ThreadWorkspace } from "../../threadWorkspace/ThreadWorkspace.ts";
import { ClaudeProviderCapabilitiesV2 } from "../Adapters/ClaudeAdapterV2.ts";
import * as EffectWorker from "../EffectWorker.ts";
import * as EventSink from "../EventSink.ts";
import * as Orchestrator from "../Orchestrator.ts";
import * as ProviderAdapterRegistry from "../ProviderAdapterRegistry.ts";
import { CLAUDE_MODEL_SELECTION } from "./fixtures/shared.ts";
import * as ProviderReplayHarness from "./ProviderReplayHarness.ts";
import { type CapturedTurn, makeTestAdapter, waitForIdle } from "./ScriptedSwitchAdapter.ts";

const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");
const threadId = ThreadId.make("thread:brief-delivery");

const BRIEF_TEXT = [
  "Goal: Tickets lives inside Work.",
  "The earlier plan gave Tickets its own toolbar slot; the user corrected that, so the toolbar gets no Tickets slot.",
  "Unfinished: the Work change is implemented on its branch but not deployed.",
].join("\n");
const DECISION_TEXT = "Tickets lives inside Work; the toolbar gets no Tickets slot.";
const OVERRIDE_TEXT = "Hold the Work deploy until the release window opens.";

const brief = (at: string): ThreadBrief => ({
  text: BRIEF_TEXT,
  revision: 1,
  author: "agent",
  updatedAt: at,
  sourceThreadId: threadId,
  sourceRunId: RunId.make("run:brief-delivery:2"),
  sourceRunAt: at,
});

const workspaceWith = (seeded: Ref.Ref<ThreadBrief | null>) =>
  Layer.mock(ThreadWorkspace)({
    readBrief: () => Ref.get(seeded),
    waitingWork: () => Effect.succeed({ questions: [], tasks: [], asks: [] }),
    previewTrackedMessages: () =>
      Effect.map(Ref.get(seeded), (current) => ({
        workspaceRevision: 0,
        asks: [],
        waitingWork: { questions: [], tasks: [] },
        brief: current,
      })),
    recordTrackedMessages: () => Effect.succeed([]),
  });

type Step =
  | { readonly kind: "send"; readonly text: string }
  | { readonly kind: "compact" }
  | { readonly kind: "restart" }
  | { readonly kind: "expire" }
  | { readonly kind: "seed" };

const SEQUENCE: ReadonlyArray<Step> = [
  { kind: "send", text: "turn-1 Plan: give Tickets its own toolbar slot." },
  { kind: "send", text: "turn-2 Correction: Tickets goes inside Work, not the toolbar." },
  { kind: "seed" },
  { kind: "send", text: "turn-3 Continue." },
  { kind: "send", text: "turn-4 Continue." },
  { kind: "compact" },
  { kind: "send", text: "turn-5 Continue." },
  { kind: "send", text: "turn-6 Continue." },
  { kind: "restart" },
  { kind: "send", text: "turn-7 Continue." },
  { kind: "send", text: "turn-8 Continue." },
  { kind: "expire" },
  { kind: "send", text: "turn-9 Continue." },
  { kind: "send", text: "turn-10 Continue." },
];

/** Runs the sequence against one database file, rebuilding the server runtime at each restart. */
const runSequence = (seed: boolean) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const cwd = yield* checkpointWorkspace(`brief-delivery-${seed ? "seeded" : "bare"}`);
    const dbPath = path.join(
      yield* fs.makeTempDirectoryScoped({ prefix: "weave-brief-delivery-" }),
      "state.sqlite",
    );
    const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
    const seededBrief = yield* Ref.make<ThreadBrief | null>(null);
    const nativeThreadGeneration = yield* Ref.make(0);
    const steps = [...SEQUENCE];
    let created = false;
    let ordinal = 0;

    const phase = Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const decisions = yield* Decisions.Decisions;
      const record = yield* ThreadRecord.ThreadRecord;
      const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
      if (!created) {
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("command:brief-delivery:create"),
          threadId,
          projectId: ProjectId.make("project:brief-delivery"),
          title: "Tickets placement",
          modelSelection: CLAUDE_MODEL_SELECTION,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
        });
        created = true;
      }
      // The session's Weave tools, as the server registers them, let decisions ride the prompt.
      yield* mcpSessions.set({
        environmentId: EnvironmentId.make("environment:brief-delivery"),
        threadId,
        providerSessionId: "provider-session:brief-delivery",
        providerInstanceId: CLAUDE_MODEL_SELECTION.instanceId,
        endpoint: "http://localhost/mcp",
        authorizationHeader: "synthetic",
        browserToolsAvailable: false,
        capabilities: new Set(["questions", "orchestration"]),
      });
      while (steps.length > 0) {
        const step = steps.shift()!;
        if (step.kind === "restart") return false;
        if (step.kind === "seed") {
          if (!seed) continue;
          const now = yield* DateTime.now;
          yield* Ref.set(seededBrief, brief(DateTime.formatIso(now)));
          yield* record.add(
            {
              threadId,
              entry: {
                kind: "decision",
                label: "Tickets placement",
                text: DECISION_TEXT,
                appliesTo: "navigation",
              },
            },
            "user",
          );
          const kept = yield* decisions.create({
            threadId,
            text: DECISION_TEXT,
            condition: "Tickets stays inside Work",
            expiry: { kind: "replaced" },
            questionId: "Q1",
          });
          yield* decisions.confirm({ id: kept.id });
          const override = yield* decisions.create({
            threadId,
            text: OVERRIDE_TEXT,
            condition: "until the release window opens",
            expiry: {
              kind: "date",
              at: DateTime.formatIso(DateTime.add(now, { hours: 1 })),
            },
            questionId: "Q2",
          });
          yield* decisions.confirm({ id: override.id });
          continue;
        }
        if (step.kind === "expire") {
          yield* TestClock.adjust("2 hours");
          continue;
        }
        if (step.kind === "compact") {
          const run = (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)!;
          const compactedAt = yield* DateTime.now;
          yield* eventSink.write({
            events: [
              {
                id: EventId.make("event:brief-delivery:compaction"),
                type: "turn-item.updated",
                threadId,
                runId: run.id,
                nodeId: run.rootNodeId!,
                occurredAt: compactedAt,
                payload: {
                  id: TurnItemId.make("item:brief-delivery:compaction"),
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
                  startedAt: compactedAt,
                  completedAt: compactedAt,
                  updatedAt: compactedAt,
                  type: "compaction",
                  driver: CLAUDE_DRIVER,
                },
              },
            ],
          });
          continue;
        }
        ordinal += 1;
        yield* TestClock.adjust("1 minute");
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          origin: { kind: "user" as const },
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`command:brief-delivery:${ordinal}`),
          threadId,
          messageId: MessageId.make(`message:brief-delivery:${ordinal}`),
          text: step.text,
          attachments: [],
          modelSelection: CLAUDE_MODEL_SELECTION,
          dispatchMode: { type: "queue_after_active" },
        });
        yield* worker.drain();
        yield* waitForIdle(threadId);
      }
      return true;
    });

    let done = false;
    while (!done) {
      // One layer value, so the runtime and the seeded services share a database connection.
      const database = SqlitePersistence.layerFromPath(dbPath).pipe(
        Layer.provide(NodeServices.layer),
      );
      const decisionsLayer = Decisions.layer.pipe(
        Layer.provideMerge(ThreadRecord.layer),
        Layer.provide(database),
      );
      const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
        makeTestAdapter({
          instanceId: CLAUDE_MODEL_SELECTION.instanceId,
          driver: CLAUDE_DRIVER,
          capabilities: ClaudeProviderCapabilitiesV2,
          modelSelection: CLAUDE_MODEL_SELECTION,
          responseByRunOrdinal: {},
          capturedTurns,
          nativeThreadGeneration,
        }),
      ]);
      done = yield* phase.pipe(
        Effect.provide(
          Layer.mergeAll(
            ProviderReplayHarness.layerWithRegistry(
              {
                name: `brief-delivery-${seed ? "seeded" : "bare"}`,
                runtimePolicyOverride: {
                  cwd,
                  approvalPolicy: "never",
                  sandboxPolicy: { type: "dangerFullAccess" },
                },
              },
              layerRegistry,
              {
                databaseLayer: database,
                recoverOnStartup: true,
                threadRecordLayer: decisionsLayer,
                decisionsLayer,
                workspaceLayer: workspaceWith(seededBrief),
              },
            ),
            decisionsLayer,
            McpProviderSessions.layer,
          ),
        ),
        Effect.scoped,
      );
    }
    return yield* Ref.get(capturedTurns);
  });

it.effect(
  "restores the corrected brief and decisions only after a reset, and drops an ended decision once",
  () =>
    Effect.gen(function* () {
      const seeded = yield* runSequence(true);
      const bare = yield* runSequence(false);
      const userTexts = SEQUENCE.flatMap((step) => (step.kind === "send" ? [step.text] : []));
      // Without anything seeded, every turn carries only the user's words.
      assert.deepEqual(
        bare.map((turn) => turn.text),
        userTexts,
      );
      assert.lengthOf(seeded, userTexts.length);
      const prompt = (turn: number) => seeded[turn - 1]!.text;
      for (const turn of [1, 2, 4, 6, 7, 8, 10]) assert.equal(prompt(turn), userTexts[turn - 1]);

      // The first turn after seeding carries the record and decisions, but not the brief.
      assert.include(prompt(3), "<weave_thread_record>");
      assert.include(prompt(3), `D-1 (applies to this thread, until replaced): ${DECISION_TEXT}`);
      assert.include(prompt(3), OVERRIDE_TEXT);
      assert.notInclude(prompt(3), "<weave_thread_brief>");

      // After a compaction the brief returns with the decisions; Claude restores its record natively.
      assert.include(prompt(5), "<weave_thread_brief>");
      assert.include(prompt(5), "not deployed");
      assert.include(prompt(5), DECISION_TEXT);
      assert.notInclude(prompt(5), "<weave_thread_record>");

      // A restart that resumes the same native conversation resends nothing.
      assert.equal(seeded[6]!.nativeThreadId, seeded[5]!.nativeThreadId);

      // The ended decision is announced once and leaves the decisions in force.
      const [expired, inForce] = prompt(9).split("<weave_decisions>");
      assert.include(expired, "<weave_decisions_expired>");
      assert.include(expired, OVERRIDE_TEXT);
      assert.include(inForce, DECISION_TEXT);
      assert.notInclude(inForce, OVERRIDE_TEXT);
      assert.notInclude(prompt(9), "<weave_thread_brief>");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
