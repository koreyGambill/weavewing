import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { CommandId, MessageId, ProjectId, ProviderDriverKind, ThreadId } from "@weave/contracts";
import { checkpointWorkspace } from "@weave/provider-testing/replayWorkspace";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";

import * as Decisions from "../../decisions/Decisions.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ThreadRecord from "../../threadRecord/ThreadRecord.ts";
import { ClaudeProviderCapabilitiesV2 } from "../Adapters/ClaudeAdapterV2.ts";
import * as EffectWorker from "../EffectWorker.ts";
import * as Orchestrator from "../Orchestrator.ts";
import * as ProviderAdapterRegistry from "../ProviderAdapterRegistry.ts";
import { CLAUDE_MODEL_SELECTION } from "./fixtures/shared.ts";
import * as ProviderReplayHarness from "./ProviderReplayHarness.ts";
import { type CapturedTurn, makeTestAdapter, waitForIdle } from "./ScriptedSwitchAdapter.ts";

const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");
const lead = ThreadId.make("thread:override-lead");
const worker = ThreadId.make("thread:override-worker");
const LABEL = "Leave test slots free";
const FIRST = "Hold your own test runs and leave the test slots free for the priority run.";
const SECOND = "Hold your own test runs; two test slots stay free for the priority run.";

it.effect(
  "delivers an agent's everywhere override to every existing conversation at its next accepted turn",
  () =>
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace("override-delivery");
      const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const refuseStarts = yield* Ref.make(0);
      const database = SqlitePersistence.layerMemory;
      const recordLayer = Decisions.layer.pipe(
        Layer.provideMerge(ThreadRecord.layer),
        Layer.provideMerge(database),
      );
      const registry = ProviderAdapterRegistry.layerFromAdapters([
        makeTestAdapter({
          instanceId: CLAUDE_MODEL_SELECTION.instanceId,
          driver: CLAUDE_DRIVER,
          capabilities: ClaudeProviderCapabilitiesV2,
          modelSelection: CLAUDE_MODEL_SELECTION,
          responseByRunOrdinal: {},
          capturedTurns,
          refuseStarts,
        }),
      ]);

      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const effects = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const record = yield* ThreadRecord.ThreadRecord;
        let ordinal = 0;
        const create = (threadId: ThreadId, projectId: string) =>
          orchestrator.dispatch({
            type: "thread.create",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make(`command:override-delivery:create:${threadId}`),
            threadId,
            projectId: ProjectId.make(projectId),
            title: threadId,
            modelSelection: CLAUDE_MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: cwd,
          });
        const send = Effect.fn("send")(function* (threadId: ThreadId) {
          ordinal += 1;
          yield* TestClock.adjust("1 second");
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            origin: { kind: "user" as const },
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make(`command:override-delivery:${ordinal}`),
            threadId,
            messageId: MessageId.make(`message:override-delivery:${ordinal}`),
            text: `turn-${ordinal}`,
            attachments: [],
            modelSelection: CLAUDE_MODEL_SELECTION,
            dispatchMode: { type: "queue_after_active" },
          });
          yield* effects.drain();
          yield* waitForIdle(threadId);
        });
        const turns = Ref.get(capturedTurns);
        const lastPrompt = Effect.map(turns, (all) => all.at(-1)!.text);

        yield* create(lead, "project:release");
        yield* create(worker, "project:docs");
        yield* send(lead);
        yield* send(worker);
        const until = DateTime.formatIso(DateTime.add(yield* DateTime.now, { hours: 1 }));
        const applied = yield* record.applyOverride(
          {
            threadId: lead,
            override: { label: LABEL, text: FIRST, appliesTo: "Test runs", until },
            scope: "everywhere",
            reason: "A priority release run needs the test machines.",
          },
          lead,
          Effect.void,
        );
        yield* effects.drain();
        // Applying starts no turn anywhere, and reading the activity is no delivery.
        assert.lengthOf(yield* turns, 2);
        assert.lengthOf((yield* record.activity({ threadId: worker })).items, 1);

        // A refused start delivers nothing, so the next accepted turn carries it.
        yield* Ref.set(refuseStarts, 1);
        yield* send(worker);
        assert.lengthOf(yield* turns, 2);
        yield* send(worker);
        assert.include(yield* lastPrompt, FIRST);
        yield* send(lead);
        assert.include(yield* lastPrompt, FIRST);
        yield* send(worker);
        assert.notInclude(yield* lastPrompt, FIRST);

        yield* record.updateOverride(
          {
            threadId: lead,
            id: applied.id,
            expectedRevision: applied.revision,
            override: { label: LABEL, text: SECOND, appliesTo: "Test runs", until },
            reason: "Two slots are enough.",
          },
          lead,
          Effect.void,
        );
        yield* send(worker);
        assert.include(yield* lastPrompt, SECOND);
        assert.notInclude(yield* lastPrompt, FIRST);

        yield* TestClock.adjust("2 hours");
        yield* send(worker);
        assert.include(yield* lastPrompt, `"${LABEL}" ended`);
        assert.notInclude(yield* lastPrompt, SECOND);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            ProviderReplayHarness.layerWithRegistry(
              {
                name: "override-delivery",
                runtimePolicyOverride: {
                  cwd,
                  approvalPolicy: "never",
                  sandboxPolicy: { type: "dangerFullAccess" },
                },
              },
              registry,
              {
                databaseLayer: database,
                threadRecordLayer: recordLayer,
                decisionsLayer: recordLayer,
              },
            ),
            recordLayer,
          ),
        ),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
