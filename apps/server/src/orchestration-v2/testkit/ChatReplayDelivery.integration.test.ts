import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  type ChatReplayTokens,
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  NodeId,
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

type Step =
  | {
      readonly kind: "send";
      readonly text: string;
      readonly refuse?: boolean;
      /** Who starts the turn; the user unless set. A wake is the provider's own turn. */
      readonly from?: "agent" | "schedule" | "wake";
    }
  | { readonly kind: "compact"; readonly afterTokenCount?: number }
  /** What Stop and Send leaves of the last run: a new root node and opening message. */
  | { readonly kind: "restarted" };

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

const startedBy = (from: Extract<Step, { kind: "send" }>["from"]) => {
  switch (from) {
    case "agent":
      return {
        origin: {
          kind: "subagent" as const,
          event: "completed" as const,
          threadId: ThreadId.make("thread:helper"),
          environmentId: EnvironmentId.make("environment:helper"),
          title: "Helper",
        },
        createdBy: "agent" as const,
        creationSource: "mcp" as const,
      };
    case "schedule":
      return {
        origin: { kind: "scheduled-task" as const, title: "Daily check" },
        createdBy: "agent" as const,
        creationSource: "server" as const,
      };
    case "wake":
      return {
        origin: { kind: "system" as const, event: "background task continuation" },
        createdBy: "agent" as const,
        creationSource: "provider" as const,
      };
    case undefined:
      return {
        origin: { kind: "user" as const },
        createdBy: "user" as const,
        creationSource: "web" as const,
      };
  }
};

const runSequence = (
  chatReplayTokens: ChatReplayTokens | null,
  sequence: ReadonlyArray<Step> = SEQUENCE,
  name = `${chatReplayTokens ?? "off"}`,
  options: {
    readonly maxPromptChars?: number;
    readonly replies?: Readonly<Record<number, string>>;
    readonly nativeRetry?: "tight" | "fresh-usage";
    readonly userFirst?: boolean;
    /** Acknowledges prompts, except these runs', which end before the provider reads them. */
    readonly unreadRunOrdinals?: ReadonlySet<number>;
  } = {},
) =>
  Effect.gen(function* () {
    const cwd = yield* checkpointWorkspace(`chat-replay-${name}`);
    const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
    const nativeThreadGeneration = yield* Ref.make(0);
    const refuseStarts = yield* Ref.make(0);
    const injectedHistory = yield* Ref.make<ReadonlyArray<unknown>>([]);
    const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
      makeTestAdapter({
        instanceId: CLAUDE_MODEL_SELECTION.instanceId,
        driver: CLAUDE_DRIVER,
        capabilities: ClaudeProviderCapabilitiesV2,
        modelSelection: CLAUDE_MODEL_SELECTION,
        responseByRunOrdinal: options.replies ?? REPLIES,
        capturedTurns,
        nativeThreadGeneration,
        refuseStarts,
        ...(options.unreadRunOrdinals === undefined
          ? {}
          : {
              unreadRunOrdinals: options.unreadRunOrdinals,
              failedRunOrdinals: options.unreadRunOrdinals,
            }),
        ...(options.nativeRetry !== undefined
          ? {
              injectedHistory,
              initialContextUsage: { usedTokens: 11_000, maxTokens: 32_000 },
              tokenUsageByRunOrdinal: {
                1: { usedTokens: 11_000, maxTokens: 32_000 },
                ...(options.nativeRetry === "fresh-usage"
                  ? { 4: { usedTokens: 11_000, maxTokens: 32_000 } }
                  : {}),
              },
            }
          : {}),
        ...(options.maxPromptChars === undefined ? {} : { maxPromptChars: options.maxPromptChars }),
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
        if (step.kind === "restarted") {
          const run = (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)!;
          yield* eventSink.write({
            events: [
              {
                id: EventId.make("event:chat-replay:restarted"),
                type: "run.updated",
                threadId,
                runId: run.id,
                occurredAt: yield* DateTime.now,
                payload: {
                  ...run,
                  rootNodeId: NodeId.make("node:chat-replay:restarted"),
                  userMessageId: MessageId.make("message:chat-replay:restarted"),
                },
              },
            ],
          });
          continue;
        }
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
                  ...(step.afterTokenCount === undefined
                    ? {}
                    : { afterTokenCount: step.afterTokenCount }),
                },
              },
            ],
          });
          continue;
        }
        ordinal += 1;
        if (step.refuse) yield* Ref.set(refuseStarts, 1);
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          ...startedBy(step.from),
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
        if (step.refuse) {
          const projection = yield* orchestrator.getThreadProjection(threadId);
          assert.equal(projection.runs.at(-1)?.status, "failed");
        }
      }
      if (options.nativeRetry !== undefined) {
        const turns = yield* Ref.get(capturedTurns);
        assert.equal(turns.at(-1)?.nativeThreadId, turns[0]?.nativeThreadId);
        assert.equal(yield* Ref.get(nativeThreadGeneration), 1);
        const deliveries = (yield* orchestrator.getThreadProjection(threadId)).contextHandoffs;
        assert.lengthOf(
          deliveries.filter((handoff) => handoff.delivery?.status === "injected"),
          2,
        );
        const injected = JSON.stringify(yield* Ref.get(injectedHistory));
        for (const step of sequence) {
          if (step.kind === "send" && step.refuse) assert.include(injected, step.text);
        }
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
          {
            serverSettings: {
              chatReplayTokens,
              ...(options.maxPromptChars === undefined &&
              options.nativeRetry === undefined &&
              options.userFirst !== true
                ? {}
                : { chatReplayPriority: "user_first" }),
            },
          },
        ),
      ),
    );
    return (yield* Ref.get(capturedTurns)).map((turn) => turn.text);
  });

it.effect("replays the chat before a compaction once, on the next turn", () =>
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

it.effect.each([
  { from: "agent", userFirst: false },
  { from: "agent", userFirst: true },
  { from: "schedule", userFirst: true },
] as const)(
  "replays once on the first turn after a compaction, started by: $from (user first: $userFirst)",
  ({ from, userFirst }) =>
    Effect.gen(function* () {
      const turns = yield* runSequence(
        5_000,
        [
          ...SEQUENCE.slice(0, 3),
          { kind: "send", text: "The helper finished its part.", from },
          { kind: "send", text: "The helper has more news.", from },
          { kind: "send", text: "What is left?" },
        ],
        `started-by-${from}-${userFirst}`,
        { userFirst },
      );
      assert.lengthOf(turns, 5);
      const first = turns[2]!;
      assert.include(first, "Move Tickets into Work and out of the toolbar.");
      // The sender is named before the block, and its message follows it.
      assert.isBelow(first.indexOf("<weave_origin "), first.indexOf("<weave_chat_replay>"));
      assert.isTrue(
        first.endsWith(
          from === "agent"
            ? '\n\nMessage from another agent, not the user:\n"The helper finished its part."'
            : "\n\nMessage from a scheduled task, not the user:\nThe helper finished its part.",
        ),
      );
      assert.notInclude(first, "User message:");
      assert.notInclude(turns[3]!, "<weave_chat_replay>");
      assert.equal(turns[4], "What is left?");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("keeps the replay for the next prompt when a long first prompt leaves no room", () =>
  Effect.gen(function* () {
    const long = `Check this log. ${"x".repeat(2_500)}`;
    const turns = yield* runSequence(
      5_000,
      [...SEQUENCE.slice(0, 3), { kind: "send", text: long }, ...SEQUENCE.slice(3)],
      "no-room",
      { maxPromptChars: 2_575 },
    );
    assert.lengthOf(turns, 5);
    assert.equal(turns[2], long);
    assert.include(turns[3]!, "<weave_chat_replay>");
    assert.notInclude(turns[4]!, "<weave_chat_replay>");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("does not replay again after the turn that carried it is restarted", () =>
  Effect.gen(function* () {
    const turns = yield* runSequence(
      5_000,
      [...SEQUENCE.slice(0, 4), { kind: "restarted" }, ...SEQUENCE.slice(4)],
      "restarted",
    );
    assert.lengthOf(turns, 4);
    assert.include(turns[2]!, "<weave_chat_replay>");
    assert.equal(turns[3], "turn-4 Continue.");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("replays again after a prompt the provider never read, then no more", () =>
  Effect.gen(function* () {
    const turns = yield* runSequence(
      5_000,
      [...SEQUENCE, { kind: "send", text: "turn-5 Continue." }],
      "unread",
      { unreadRunOrdinals: new Set([3]) },
    );
    assert.deepEqual(
      turns.map((turn) => turn.includes("<weave_chat_replay>")),
      [false, false, true, true, false],
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("keeps the replay for the next prompt after a turn the provider woke by itself", () =>
  Effect.gen(function* () {
    const turns = yield* runSequence(
      5_000,
      [
        ...SEQUENCE.slice(0, 3),
        { kind: "send", text: "Background command finished.", from: "wake" },
        ...SEQUENCE.slice(3),
      ],
      "provider-wake",
    );
    assert.lengthOf(turns, 5);
    assert.notInclude(turns[2]!, "<weave_chat_replay>");
    assert.include(turns[3]!, "<weave_chat_replay>");
    assert.notInclude(turns[4]!, "<weave_chat_replay>");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("keeps the newer correction when older ASCII chat exceeds the prompt limit", () =>
  Effect.gen(function* () {
    const older = `Earlier instructions: ${"a".repeat(1_700)}`;
    const correction = `Correction: ${"訂".repeat(1_350)}`;
    const prompt = "Continue with the correction.";
    const turns = yield* runSequence(
      5_000,
      [
        { kind: "send", text: older },
        { kind: "send", text: correction },
        { kind: "compact" },
        { kind: "send", text: prompt },
      ],
      "character-limit",
      { maxPromptChars: 2_700 },
    );
    assert.lengthOf(turns, 3);
    assert.include(turns[2]!, correction);
    assert.notInclude(turns[2]!, "Earlier instructions");
    assert.include(turns[2]!, "[1 earlier message from the user missing here]");
    assert.isAtMost(turns[2]!.length, 2_700);
    assert.isTrue(turns[2]!.endsWith(prompt));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("shortens a withdrawal that exceeds the inline budget", () =>
  Effect.gen(function* () {
    const turns = yield* runSequence(
      5_000,
      [
        { kind: "send", text: "Remove the toolbar shortcut." },
        { kind: "send", text: `Keep the shortcut. ${"It is still in use. ".repeat(200)}` },
        { kind: "compact" },
        { kind: "send", text: "Continue" },
      ],
      "oversized-withdrawal",
      { maxPromptChars: 2_575, replies: { 1: "I can remove the shortcut." } },
    );
    assert.lengthOf(turns, 3);
    assert.include(turns[2]!, '"Keep the shortcut. It is still in use.');
    assert.match(turns[2]!, /"\n\[\d+ characters missing here\]\n"/);
    assert.isAtMost(turns[2]!.length, 2_575);
    assert.isTrue(turns[2]!.endsWith("Continue"));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("keeps inline retry history and the new prompt when replay would overflow", () =>
  Effect.gen(function* () {
    const old = `Old instructions ${"o".repeat(2_800)}`;
    const missed = `Missed request ${"m".repeat(450)}`;
    const prompt = "Continue with the missed request.";
    const turns = yield* runSequence(
      5_000,
      [
        { kind: "send", text: old },
        { kind: "compact" },
        { kind: "send", text: missed, refuse: true },
        { kind: "send", text: prompt },
      ],
      "inline-retry",
      { maxPromptChars: 4_600 },
    );
    assert.lengthOf(turns, 2);
    assert.include(turns[1]!, missed);
    assert.notInclude(turns[1]!, old);
    assert.isAtMost(turns[1]!.length, 4_600);
    assert.isTrue(turns[1]!.endsWith(prompt));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect.each(["tight", "fresh-usage", "off"] as const)(
  "budgets replay after two refused prompts leave injected history (%s)",
  (mode) =>
    Effect.gen(function* () {
      const old = `Old context ${"o".repeat(6_000)}`;
      const prompt = "Start this work now.";
      const turns = yield* runSequence(
        mode === "off" ? null : 5_000,
        [
          { kind: "send", text: old },
          { kind: "compact", afterTokenCount: 11_000 },
          { kind: "send", text: `Missed one ${"a".repeat(4_500)}`, refuse: true },
          { kind: "send", text: `Missed two ${"b".repeat(4_500)}`, refuse: true },
          ...(mode === "fresh-usage" ? [{ kind: "send" as const, text: "/goal" }] : []),
          { kind: "send", text: prompt },
          { kind: "send", text: "Continue." },
        ],
        `native-retry-${mode}`,
        { nativeRetry: mode === "fresh-usage" ? mode : "tight" },
      );
      assert.lengthOf(turns, mode === "fresh-usage" ? 4 : 3);
      const resumed = turns.at(-2)!;
      assert.isTrue(resumed.endsWith(prompt));
      if (mode === "fresh-usage") assert.include(resumed, old);
      else assert.notInclude(resumed, old);
      assert.equal(turns.at(-1), "Continue.");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("keeps the replay for the next prompt after a /goal control turn", () =>
  Effect.gen(function* () {
    const sequence: ReadonlyArray<Step> = [
      ...SEQUENCE.slice(0, 3),
      { kind: "send", text: "/goal" },
      ...SEQUENCE.slice(3),
    ];
    const turns = yield* runSequence(5_000, sequence, "goal-status");
    assert.lengthOf(turns, 5);
    assert.equal(turns[2], "/goal");
    assert.include(turns[3]!, "<weave_chat_replay>");
    assert.include(turns[3]!, REPLIES[2]);
    assert.notInclude(turns[4]!, "<weave_chat_replay>");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
