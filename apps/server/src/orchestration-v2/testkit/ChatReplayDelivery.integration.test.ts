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
  ScheduledTaskId,
  ThreadId,
  TurnItemId,
} from "@weave/contracts";
import { checkpointWorkspace } from "@weave/provider-testing/replayWorkspace";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Tracer from "effect/Tracer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { ClaudeProviderCapabilitiesV2 } from "../Adapters/ClaudeAdapterV2.ts";
import { CodexProviderCapabilitiesV2 } from "../Adapters/CodexAdapterV2.ts";
import * as EffectWorker from "../EffectWorker.ts";
import * as EventSink from "../EventSink.ts";
import * as Orchestrator from "../Orchestrator.ts";
import * as ProviderAdapterRegistry from "../ProviderAdapterRegistry.ts";
import { CLAUDE_MODEL_SELECTION, CODEX_MODEL_SELECTION } from "./fixtures/shared.ts";
import * as ProviderReplayHarness from "./ProviderReplayHarness.ts";
import { unattributed } from "../../profiles/wordsOf.testkit.ts";
import { type CapturedTurn, makeTestAdapter, waitForIdle } from "./ScriptedSwitchAdapter.ts";

const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");
const CODEX_DRIVER = ProviderDriverKind.make("codex");
const threadId = ThreadId.make("thread:chat-replay");

type Step =
  | {
      readonly kind: "send";
      readonly text: string;
      readonly refuse?: boolean;
      /** Who starts the turn; the user unless set. A wake is the provider's own turn. */
      readonly from?: "agent" | "schedule" | "wake";
      /** Sends the turn to the thread's second provider. */
      readonly toCodex?: true;
      /** Starts the turn in a fresh session. */
      readonly fresh?: true;
    }
  | { readonly kind: "compact"; readonly afterTokenCount?: number }
  /** Messages other agents sent and the replies to them, one row each. */
  | { readonly kind: "agents"; readonly rows: number }
  /** Messages the user typed, one row each. */
  | { readonly kind: "typed"; readonly text: string; readonly rows: number }
  /** A reply of the thread's first run that arrives only now. */
  | { readonly kind: "late reply"; readonly text: string; readonly afterCompaction?: true }
  | { readonly kind: "rewound" }
  /** Whether the query for the replay can run. */
  | { readonly kind: "readable"; readonly readable: boolean }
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
  /** `default` leaves both settings to what a new installation has. */
  chatReplayTokens: ChatReplayTokens | null | "default",
  sequence: ReadonlyArray<Step> = SEQUENCE,
  name = `${chatReplayTokens ?? "off"}`,
  options: {
    readonly maxPromptChars?: number;
    readonly replies?: Readonly<Record<number, string>>;
    readonly nativeRetry?: "tight" | "fresh-usage";
    readonly userFirst?: boolean;
    /** Acknowledges prompts, except these runs', which end before the provider reads them. */
    readonly unreadRunOrdinals?: ReadonlySet<number>;
    /** Collects the name of every span. */
    readonly spans?: Array<string>;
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
      makeTestAdapter({
        instanceId: CODEX_MODEL_SELECTION.instanceId,
        driver: CODEX_DRIVER,
        capabilities: CodexProviderCapabilitiesV2,
        modelSelection: CODEX_MODEL_SELECTION,
        responseByRunOrdinal: options.replies ?? REPLIES,
        capturedTurns,
        nativeThreadGeneration,
      }),
    ]);
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const sql = yield* SqlClient.SqlClient;
      const [{ sql: conversationIndex }] = (yield* sql<{ readonly sql: string }>`
        SELECT sql FROM sqlite_master
        WHERE name = 'orchestration_v2_projection_turn_items_conversation_idx'`) as [
        { readonly sql: string },
      ];
      // The projection leaves out rows from before a fresh session, so the last number is kept here.
      let lastOrdinal = 999;
      const latest = Effect.gen(function* () {
        const { runs, turnItems } = yield* orchestrator.getThreadProjection(threadId);
        return {
          run: runs.findLast((run) => run.status !== "rolled_back")!,
          turnItems,
          nextOrdinal: Math.max(lastOrdinal, ...turnItems.map((item) => item.ordinal)) + 1,
        };
      });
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
        if (step.kind === "readable") {
          // The replay's query names this index, so without it only that query fails.
          yield* step.readable
            ? sql.unsafe(conversationIndex)
            : sql`DROP INDEX orchestration_v2_projection_turn_items_conversation_idx`;
          continue;
        }
        if (step.kind === "rewound") {
          const { run } = yield* latest;
          yield* eventSink.write({
            events: [
              {
                id: EventId.make("event:chat-replay:rewound"),
                type: "run.updated",
                threadId,
                runId: run.id,
                occurredAt: yield* DateTime.now,
                payload: { ...run, status: "rolled_back" },
              },
            ],
          });
          continue;
        }
        if (step.kind === "agents" || step.kind === "typed" || step.kind === "late reply") {
          const { run: latestRun, turnItems, nextOrdinal } = yield* latest;
          const run =
            step.kind === "late reply"
              ? (yield* orchestrator.getThreadProjection(threadId)).runs[0]!
              : latestRun;
          const occurredAt = yield* DateTime.now;
          const prompt = turnItems.find((item) => item.type === "user_message")!;
          const reply = turnItems.find((item) => item.type === "assistant_message")!;
          yield* eventSink.write({
            events: Array.from(
              { length: step.kind === "late reply" ? 1 : step.rows },
              (_, index) => {
                const ordinal = nextOrdinal + index;
                lastOrdinal = ordinal;
                const row = {
                  id: TurnItemId.make(`item:chat-replay:agents:${ordinal}`),
                  messageId: MessageId.make(`message:chat-replay:agents:${ordinal}`),
                  runId: run.id,
                  nodeId: run.rootNodeId,
                  ordinal,
                  startedAt: occurredAt,
                  completedAt: occurredAt,
                  updatedAt: occurredAt,
                };
                return {
                  id: EventId.make(`event:chat-replay:agents:${ordinal}`),
                  type: "turn-item.updated" as const,
                  threadId,
                  runId: run.id,
                  nodeId: run.rootNodeId!,
                  occurredAt,
                  payload:
                    step.kind === "typed"
                      ? { ...prompt, ...row, ...startedBy(undefined), text: step.text }
                      : step.kind === "late reply"
                        ? {
                            ...reply,
                            ...row,
                            text: step.text,
                            ...(step.afterCompaction
                              ? { completedAt: DateTime.add(occurredAt, { days: 1 }) }
                              : {}),
                          }
                        : index % 2 === 0
                          ? {
                              ...prompt,
                              ...row,
                              ...startedBy("agent"),
                              text: `Helper report ${ordinal}`,
                            }
                          : { ...reply, ...row, text: `Noted ${ordinal}` },
                };
              },
            ),
          });
          continue;
        }
        if (step.kind === "compact") {
          const { run, nextOrdinal } = yield* latest;
          const compactedAt = yield* DateTime.now;
          yield* eventSink.write({
            events: [
              {
                id: EventId.make(`event:chat-replay:compaction:${nextOrdinal}`),
                type: "turn-item.updated",
                threadId,
                runId: run.id,
                nodeId: run.rootNodeId!,
                occurredAt: compactedAt,
                payload: {
                  id: TurnItemId.make(`item:chat-replay:compaction:${nextOrdinal}`),
                  threadId,
                  runId: run.id,
                  nodeId: run.rootNodeId,
                  providerThreadId: run.providerThreadId,
                  providerTurnId: null,
                  nativeItemRef: null,
                  parentItemId: null,
                  ordinal: nextOrdinal,
                  status: "completed",
                  title: null,
                  startedAt: compactedAt,
                  completedAt: compactedAt,
                  updatedAt: compactedAt,
                  type: "compaction",
                  driver:
                    run.providerInstanceId === CODEX_MODEL_SELECTION.instanceId
                      ? CODEX_DRIVER
                      : CLAUDE_DRIVER,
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
        yield* orchestrator.dispatch(
          unattributed({
            type: "message.dispatch",
            ...startedBy(step.from),
            commandId: CommandId.make(`command:chat-replay:${ordinal}`),
            threadId,
            messageId: MessageId.make(`message:chat-replay:${ordinal}`),
            text: step.text,
            attachments: [],
            modelSelection: step.toCodex ? CODEX_MODEL_SELECTION : CLAUDE_MODEL_SELECTION,
            dispatchMode: { type: "queue_after_active" },
            ...(step.fresh ? { freshContext: true } : {}),
            ...(step.fresh && step.from === "schedule"
              ? { scheduledTaskId: ScheduledTaskId.make("scheduled-chat-replay") }
              : {}),
          }),
        );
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
        // The harness keeps its database in this same layer, so the test can reach it.
        Layer.merge(
          SqlitePersistence.layerMemory,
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
              serverSettings:
                chatReplayTokens === "default"
                  ? {}
                  : {
                      chatReplayTokens,
                      chatReplayPriority:
                        options.maxPromptChars === undefined &&
                        options.nativeRetry === undefined &&
                        options.userFirst !== true
                          ? "chronological"
                          : "user_first",
                    },
            },
          ),
        ),
      ),
    );
    return (yield* Ref.get(capturedTurns)).map((turn) => turn.text);
  }).pipe((sequenceRun) =>
    options.spans === undefined
      ? sequenceRun
      : sequenceRun.pipe(
          Effect.withTracer(
            Tracer.make({
              span(span) {
                options.spans!.push(span.name);
                return new Tracer.NativeSpan(span);
              },
            }),
          ),
        ),
  );

it.effect("replays the chat before a compaction once, on the next turn", () =>
  Effect.gen(function* () {
    const off = yield* runSequence(null);
    const on = yield* runSequence(5_000);
    const userTexts = SEQUENCE.flatMap((step) => (step.kind === "send" ? [step.text] : []));
    // Off: every turn carries only the user's words.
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

it.effect("replays 5k tokens with the user's messages first unless a setting says otherwise", () =>
  Effect.gen(function* () {
    const byDefault = yield* runSequence("default");
    assert.include(byDefault[2], "Replay favors user messages.");
    assert.deepEqual(
      byDefault,
      yield* runSequence(5_000, SEQUENCE, "user-first", { userFirst: true }),
    );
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

const send = (text: string, more: Partial<Extract<Step, { kind: "send" }>> = {}): Step => ({
  kind: "send",
  text,
  ...more,
});
const isReplay = (turn: string) => turn.includes("<weave_chat_replay>");
const [FIRST, YES] = SEQUENCE.slice(0, 2) as [Step, Step];

// The newest 300 rows end just before the user's last message, on it, and long after it.
it.effect.each([298, 299, 700])(
  "replays the user's messages and the question they answer from before %i rows of other agents",
  (rows) =>
    Effect.gen(function* () {
      const turns = yield* runSequence(
        5_000,
        [
          FIRST,
          YES,
          { kind: "agents", rows },
          { kind: "compact" },
          send("The helper is done.", { from: "agent" }),
          send("Continue."),
        ],
        `far-back-${rows}`,
        { userFirst: true },
      );
      assert.deepEqual(turns.map(isReplay), [false, false, true, false]);
      const order = ["turn-1 Move Tickets", REPLIES[1], "turn-2 yes"].map((text) =>
        turns[2]!.indexOf(text),
      );
      assert.notInclude(order, -1);
      assert.deepEqual(
        order,
        order.toSorted((a, b) => a - b),
      );
      assert.notInclude(turns[2]!, "Helper report");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("replays the user's messages again after a second compaction", () =>
  Effect.gen(function* () {
    const turns = yield* runSequence(
      5_000,
      [
        FIRST,
        YES,
        { kind: "agents", rows: 320 },
        { kind: "compact" },
        send("turn-3 Leave the shortcut."),
        { kind: "agents", rows: 320 },
        { kind: "compact" },
        send("Continue."),
        send("Continue."),
      ],
      "two-compactions",
      { userFirst: true },
    );
    assert.deepEqual(turns.map(isReplay), [false, false, true, true, false]);
    for (const text of ["turn-1 Move Tickets", "turn-2 yes", "turn-3 Leave the shortcut."])
      assert.include(turns[3]!, text);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("never brings back a rewound message from far back", () =>
  Effect.gen(function* () {
    const turns = yield* runSequence(
      5_000,
      [
        FIRST,
        YES,
        { kind: "rewound" },
        { kind: "agents", rows: 320 },
        { kind: "compact" },
        send("Continue."),
      ],
      "rewound",
      { userFirst: true },
    );
    assert.include(turns[2]!, "turn-1 Move Tickets");
    assert.notInclude(turns[2]!, "turn-2 yes");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("replays what the user said to both providers after a switch", () =>
  Effect.gen(function* () {
    const turns = yield* runSequence(
      5_000,
      [
        FIRST,
        send("turn-2 Use the new menu.", { toCodex: true }),
        { kind: "agents", rows: 320 },
        { kind: "compact" },
        send("Continue.", { toCodex: true }),
        send("Continue.", { toCodex: true }),
      ],
      "switched",
      { userFirst: true },
    );
    assert.deepEqual(turns.map(isReplay), [false, false, true, false]);
    assert.include(turns[2]!, "turn-1 Move Tickets");
    assert.include(turns[2]!, "turn-2 Use the new menu.");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("looks once for the user's messages in a thread that has none", () =>
  Effect.gen(function* () {
    const spans: Array<string> = [];
    const fromAgent = { from: "agent" } as const;
    const turns = yield* runSequence(
      5_000,
      [
        send("Task for you.", fromAgent),
        { kind: "agents", rows: 320 },
        { kind: "compact" },
        send("News.", fromAgent),
        send("More news.", fromAgent),
        send("Last news.", fromAgent),
      ],
      "no-user",
      { userFirst: true, spans },
    );
    assert.deepEqual(turns.map(isReplay), [false, false, false, false]);
    assert.lengthOf(
      spans.filter((name) => name === "readChatReplaySource"),
      1,
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("keeps the replay for the next prompt when the chat could not be read", () =>
  Effect.gen(function* () {
    const turns = yield* runSequence(
      5_000,
      [
        FIRST,
        YES,
        { kind: "agents", rows: 320 },
        { kind: "compact" },
        { kind: "readable", readable: false },
        send("Continue."),
        { kind: "readable", readable: true },
        send("Continue."),
      ],
      "unreadable",
      { userFirst: true },
    );
    assert.deepEqual(turns.map(isReplay), [false, false, false, true]);
    assert.include(turns[3]!, "turn-1 Move Tickets");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("does not let commands and later messages take the places of the user's words", () =>
  Effect.gen(function* () {
    const turns = yield* runSequence(
      5_000,
      [
        FIRST,
        YES,
        { kind: "agents", rows: 320 },
        { kind: "typed", text: "/compact", rows: 60 },
        { kind: "compact" },
        { kind: "typed", text: "Later words.", rows: 60 },
        send("Continue."),
      ],
      "commands",
      { userFirst: true },
    );
    assert.include(turns[2]!, "turn-1 Move Tickets");
    assert.include(turns[2]!, "turn-2 yes");
    assert.notInclude(turns[2]!, "Later words.");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("finds the user's words since a fresh session, past a late reply of an older one", () =>
  Effect.gen(function* () {
    const spans: Array<string> = [];
    const turns = yield* runSequence(
      5_000,
      [
        FIRST,
        send("turn-2 Start over.", { fresh: true }),
        { kind: "typed", text: "/compact", rows: 60 },
        { kind: "late reply", text: "Late news." },
        { kind: "agents", rows: 320 },
        { kind: "late reply", text: "Later news." },
        { kind: "compact" },
        send("Continue."),
        send("Continue."),
      ],
      "fresh-session",
      { userFirst: true, spans },
    );
    assert.deepEqual(turns.map(isReplay), [false, false, true, false]);
    assert.include(turns[2]!, "turn-2 Start over.");
    for (const text of ["turn-1 Move Tickets", "Late news.", "Later news."])
      assert.notInclude(turns[2]!, text);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("keeps the question of a short answer when a scheduled run came between them", () =>
  Effect.gen(function* () {
    const turns = yield* runSequence(
      5_000,
      [
        FIRST,
        send("Scheduled check.", { from: "schedule", fresh: true }),
        YES,
        { kind: "agents", rows: 320 },
        { kind: "compact" },
        send("Continue."),
      ],
      "scheduled-between",
      { userFirst: true, replies: { 1: REPLIES[1], 2: "Private scheduled reply" } },
    );
    const order = ["turn-1 Move Tickets", REPLIES[1], "turn-2 yes"].map((text) =>
      turns.at(-1)!.indexOf(text),
    );
    assert.notInclude(order, -1);
    assert.deepEqual(
      order,
      order.toSorted((a, b) => a - b),
    );
    assert.notInclude(turns.at(-1)!, "Private scheduled reply");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

// With 20 of the user's messages among the newest rows nothing is added, and none is left out.
it.effect.each([
  { recent: 30, addsOlder: false },
  { recent: 10, addsOlder: true },
])("keeps all $recent recent messages of the user (adds older: $addsOlder)", (testCase) =>
  Effect.gen(function* () {
    const turns = yield* runSequence(
      5_000,
      [
        FIRST,
        { kind: "agents", rows: 320 },
        { kind: "typed", text: "Recent words.", rows: testCase.recent },
        { kind: "compact" },
        send("Continue."),
      ],
      `recent-${testCase.recent}`,
      { userFirst: true },
    );
    const replay = turns[1]!;
    assert.lengthOf(replay.match(/Recent words\./g) ?? [], testCase.recent);
    assert.equal(replay.includes("turn-1 Move Tickets"), testCase.addsOlder);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect.each([
  { name: "blank", replies: [{ text: "\u00a0" }, { text: "\u00a0" }] },
  { name: "unfinished", replies: [{ text: "Still working.", afterCompaction: true as const }] },
])("keeps the question of a short answer when the reply before it is $name", ({ name, replies }) =>
  Effect.gen(function* () {
    const turns = yield* runSequence(
      5_000,
      [
        FIRST,
        ...replies.map((reply) => ({ kind: "late reply" as const, ...reply })),
        YES,
        { kind: "agents", rows: 320 },
        { kind: "compact" },
        send("Continue."),
      ],
      `past-${name}`,
      { userFirst: true },
    );
    assert.include(turns[2]!, "turn-2 yes");
    assert.include(turns[2]!, REPLIES[1]);
    assert.notInclude(turns[2]!, "Still working.");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
