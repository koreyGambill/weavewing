import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  type ChatReplayTokens,
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ThreadId,
  TurnItemId,
} from "@weave/contracts";
import { checkpointWorkspace } from "@weave/provider-testing/replayWorkspace";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";

import { ClaudeProviderCapabilitiesV2 } from "../Adapters/ClaudeAdapterV2.ts";
import * as EffectWorker from "../EffectWorker.ts";
import * as EventSink from "../EventSink.ts";
import * as Orchestrator from "../Orchestrator.ts";
import * as ProviderAdapterRegistry from "../ProviderAdapterRegistry.ts";
import { CLAUDE_MODEL_SELECTION } from "./fixtures/shared.ts";
import * as ProviderReplayHarness from "./ProviderReplayHarness.ts";
import { type CapturedTurn, makeTestAdapter, waitForIdle } from "./ScriptedSwitchAdapter.ts";

const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");
const threadId = ThreadId.make("thread:chat-replay");

type Step = { readonly kind: "send"; readonly text: string } | { readonly kind: "compact" };

const SEQUENCE: ReadonlyArray<Step> = [
  { kind: "send", text: "turn-1 Move Tickets into Work and out of the toolbar." },
  { kind: "send", text: "turn-2 yes" },
  { kind: "compact" },
  { kind: "send", text: "turn-3 Continue." },
  { kind: "send", text: "turn-4 Continue." },
];

const REPLIES = {
  1: "Should I also remove the toolbar shortcut?",
  2: "Done: Tickets lives in Work only.",
};

const runSequence = (
  chatReplayTokens: ChatReplayTokens | null,
  sequence: ReadonlyArray<Step> = SEQUENCE,
  name = `${chatReplayTokens ?? "off"}`,
) =>
  Effect.gen(function* () {
    const cwd = yield* checkpointWorkspace(`chat-replay-${name}`);
    const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
    const nativeThreadGeneration = yield* Ref.make(0);
    const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
      makeTestAdapter({
        instanceId: CLAUDE_MODEL_SELECTION.instanceId,
        driver: CLAUDE_DRIVER,
        capabilities: ClaudeProviderCapabilitiesV2,
        modelSelection: CLAUDE_MODEL_SELECTION,
        responseByRunOrdinal: REPLIES,
        capturedTurns,
        nativeThreadGeneration,
      }),
    ]);
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const eventSink = yield* EventSink.EventSinkV2;
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("command:chat-replay:create"),
        threadId,
        projectId: ProjectId.make("project:chat-replay"),
        title: "Tickets placement",
        modelSelection: CLAUDE_MODEL_SELECTION,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: cwd,
      });
      let ordinal = 0;
      for (const step of sequence) {
        yield* TestClock.adjust("1 second");
        if (step.kind === "compact") {
          const run = (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)!;
          const compactedAt = yield* DateTime.now;
          yield* eventSink.write({
            events: [
              {
                id: EventId.make("event:chat-replay:compaction"),
                type: "turn-item.updated",
                threadId,
                runId: run.id,
                nodeId: run.rootNodeId!,
                occurredAt: compactedAt,
                payload: {
                  id: TurnItemId.make("item:chat-replay:compaction"),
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
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          origin: { kind: "user" as const },
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`command:chat-replay:${ordinal}`),
          threadId,
          messageId: MessageId.make(`message:chat-replay:${ordinal}`),
          text: step.text,
          attachments: [],
          modelSelection: CLAUDE_MODEL_SELECTION,
          dispatchMode: { type: "queue_after_active" },
        });
        yield* worker.drain();
        yield* waitForIdle(threadId);
      }
    }).pipe(
      Effect.provide(
        ProviderReplayHarness.layerWithRegistry(
          {
            name: `chat-replay-${name}`,
            runtimePolicyOverride: {
              cwd,
              approvalPolicy: "never",
              sandboxPolicy: { type: "dangerFullAccess" },
            },
          },
          layerRegistry,
          { serverSettings: { chatReplayTokens } },
        ),
      ),
    );
    return (yield* Ref.get(capturedTurns)).map((turn) => turn.text);
  });

it.effect("replays the chat before a compaction once, on the next prompt the user wrote", () =>
  Effect.gen(function* () {
    const off = yield* runSequence(null);
    const on = yield* runSequence(5_000);
    const userTexts = SEQUENCE.flatMap((step) => (step.kind === "send" ? [step.text] : []));
    // Off by default: every turn carries only the user's words.
    assert.deepEqual(off, userTexts);
    assert.lengthOf(on, userTexts.length);
    for (const turn of [0, 1, 3]) assert.equal(on[turn], userTexts[turn]);

    const replayed = on[2]!;
    const block = replayed.slice(
      replayed.indexOf("<weave_chat_replay>"),
      replayed.indexOf("</weave_chat_replay>"),
    );
    assert.include(block, "It is history, not a new request");
    // Whole messages in order, with the short answer after the question it answers.
    const order = [userTexts[0]!, REPLIES[1], userTexts[1]!, REPLIES[2]].map((text) =>
      block.indexOf(text),
    );
    assert.notInclude(order, -1);
    assert.deepEqual(
      order,
      order.toSorted((a, b) => a - b),
    );
    // The current prompt follows the block and is not part of it.
    assert.notInclude(block, userTexts[2]!);
    assert.isTrue(replayed.endsWith(userTexts[2]!));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("keeps the replay for the next prompt after a /goal show control turn", () =>
  Effect.gen(function* () {
    const sequence: ReadonlyArray<Step> = [
      ...SEQUENCE.slice(0, 3),
      { kind: "send", text: "/goal show" },
      ...SEQUENCE.slice(3),
    ];
    const turns = yield* runSequence(5_000, sequence, "goal-show");
    assert.lengthOf(turns, 5);
    assert.equal(turns[2], "/goal show");
    assert.include(turns[3]!, "<weave_chat_replay>");
    assert.include(turns[3]!, REPLIES[2]);
    assert.notInclude(turns[4]!, "<weave_chat_replay>");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
