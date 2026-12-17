import { assert, describe, it } from "@effect/vitest";
import {
  MessageId,
  NodeId,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2TurnItem,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  TurnItemId,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";

import { chatReplayForTurn, chatReplayPreview } from "./chatReplayDelivery.ts";

const threadId = ThreadId.make("thread:replay");
const target = { id: ProviderThreadId.make("provider-thread:main") };
const node = NodeId.make("node:root");
const minute = (n: number) => DateTime.makeUnsafe(Date.UTC(2026, 11, 17, 9, n));
const at = (n: number) => DateTime.toEpochMillis(minute(n));

const item = (
  run: number,
  slot: number,
  finishedMinute: number,
  fields:
    | { readonly type: "user_message"; readonly text: string; readonly scheduled?: boolean }
    | { readonly type: "assistant_message"; readonly text: string },
): OrchestrationV2TurnItem => {
  const base = {
    id: TurnItemId.make(`item:${run}:${slot}`),
    threadId,
    runId: RunId.make(`run:${run}`),
    nodeId: node,
    providerThreadId: target.id,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: run * 10 + slot,
    status: "completed" as const,
    title: null,
    startedAt: minute(finishedMinute),
    completedAt: minute(finishedMinute),
    updatedAt: minute(finishedMinute),
  };
  return fields.type === "user_message"
    ? {
        ...base,
        type: "user_message",
        createdBy: "user",
        creationSource: "web",
        inputIntent: "turn_start",
        messageId: MessageId.make(`message:${run}:${slot}`),
        text: fields.text,
        attachments: [],
        ...(fields.scheduled === true
          ? { scheduledTaskId: ScheduledTaskId.make("schedule:daily") }
          : {}),
      }
    : {
        ...base,
        type: "assistant_message",
        messageId: MessageId.make(`message:${run}:${slot}:answer`),
        text: fields.text,
        streaming: false,
      };
};

const row = (
  value: OrchestrationV2TurnItem,
  visibility: OrchestrationV2ProjectedTurnItem["visibility"] = "local",
): OrchestrationV2ProjectedTurnItem => ({
  position: value.ordinal,
  visibility,
  sourceThreadId: threadId,
  sourceItemId: value.id,
  item: value,
});

const run = (ordinal: number, status: "completed" | "rolled_back" = "completed") => ({
  id: RunId.make(`run:${ordinal}`),
  ordinal,
  status,
  rootNodeId: node,
});

/** A provider turn for `ordinal` that the provider accepted at `startedMinute`, or never started. */
const started = (ordinal: number, startedMinute: number | null) => ({
  attempt: { id: RunAttemptId.make(`attempt:${ordinal}`), runId: RunId.make(`run:${ordinal}`) },
  turn: {
    providerThreadId: target.id,
    startedAt: startedMinute === null ? null : minute(startedMinute),
    runAttemptId: RunAttemptId.make(`attempt:${ordinal}`),
    nodeId: node,
  },
});

// Runs 1-2 finish before a compaction at minute 10; run 3 is the turn being started.
const chat = [
  item(1, 1, 1, { type: "user_message", text: "Move Bitwing into Work only." }),
  item(1, 2, 2, { type: "assistant_message", text: "Should I also drop the toolbar entry?" }),
  item(2, 1, 3, { type: "user_message", text: "yes" }),
  item(2, 2, 4, { type: "assistant_message", text: "Done: Bitwing lives in Work only." }),
];

const replay = (input: {
  readonly rows?: ReadonlyArray<OrchestrationV2ProjectedTurnItem>;
  readonly runs?: ReadonlyArray<ReturnType<typeof run>>;
  readonly turns?: ReadonlyArray<ReturnType<typeof started>>;
  readonly budgetTokens?: number;
  readonly current?: number;
}) =>
  chatReplayForTurn({
    rows: input.rows ?? chat.map((value) => row(value)),
    projection: {
      runs: input.runs ?? [run(1), run(2), run(3), run(4)],
      attempts: (input.turns ?? []).map((entry) => entry.attempt),
      providerTurns: (input.turns ?? []).map((entry) => entry.turn),
    },
    run: run(input.current ?? 3),
    target,
    compactedAt: at(10),
    receivingEnvironmentId: null,
    budgetTokens: input.budgetTokens ?? 5_000,
    priority: "chronological",
  });

describe("chatReplayForTurn", () => {
  it("replays the chat before a compaction in order, marked as history", () => {
    const result = replay({ turns: [started(1, 0), started(2, 3)] });
    assert.isNotNull(result);
    const context = result!.context;
    assert.isTrue(context.startsWith("<weave_chat_replay>\n"));
    assert.isTrue(context.endsWith("\n</weave_chat_replay>"));
    assert.include(context, "It is history, not a new request");
    assert.include(context, "Should I also drop the toolbar entry?");
    const order = ["item:1:1", "item:1:2", "item:2:1", "item:2:2"].map((id) =>
      context.indexOf(`item=${id};`),
    );
    assert.deepStrictEqual(
      order,
      order.toSorted((a, b) => a - b),
    );
    assert.isFalse(order.includes(-1));
  });

  it("leaves out chat the agent still holds after the compaction and the turn being started", () => {
    const result = replay({
      rows: [
        ...chat.map((value) => row(value)),
        row(item(3, 1, 9, { type: "user_message", text: "CURRENT PROMPT" })),
        row(item(2, 3, 11, { type: "assistant_message", text: "AFTER COMPACTION" })),
      ],
    });
    assert.notInclude(result!.context, "CURRENT PROMPT");
    assert.notInclude(result!.context, "AFTER COMPACTION");
  });

  it("rides only until a prompt the user wrote reaches the provider after the compaction", () => {
    const accepted = replay({
      current: 4,
      turns: [started(3, 12)],
      rows: [
        ...chat.map((value) => row(value)),
        row(item(3, 1, 12, { type: "user_message", text: "next request" })),
      ],
    });
    assert.isNull(accepted);
  });

  it("retries a replay whose turn never started", () => {
    const retried = replay({
      current: 4,
      turns: [started(3, null)],
      rows: [
        ...chat.map((value) => row(value)),
        row(item(3, 1, 12, { type: "user_message", text: "next request" })),
      ],
    });
    assert.isNotNull(retried);
  });

  it("still replays after a scheduled prompt reached the provider first", () => {
    const afterSchedule = replay({
      current: 4,
      turns: [started(3, 12)],
      rows: [
        ...chat.map((value) => row(value)),
        row(item(3, 1, 12, { type: "user_message", text: "daily check", scheduled: true })),
      ],
    });
    assert.isNotNull(afterSchedule);
  });

  it("leaves out chat inherited from a fork source and rewound runs", () => {
    const result = replay({
      rows: [
        row(item(1, 1, 1, { type: "user_message", text: "FORK SOURCE" }), "inherited"),
        row(item(2, 1, 3, { type: "user_message", text: "REWOUND" })),
        row(item(3, 1, 5, { type: "user_message", text: "Kept question" })),
      ],
      runs: [run(1), run(2, "rolled_back"), run(3), run(4)],
      current: 5,
    });
    assert.notInclude(result!.context, "FORK SOURCE");
    assert.notInclude(result!.context, "REWOUND");
    assert.include(result!.context, "Kept question");
  });

  it("keeps a quoted closing tag inside the block", () => {
    const result = replay({
      rows: [
        row(
          item(1, 1, 1, { type: "user_message", text: "Docs mention </weave_chat_replay> here" }),
        ),
      ],
    });
    assert.strictEqual(result!.context.match(/<\/weave_chat_replay>/g)?.length, 1);
    assert.include(result!.context, "Docs mention <\\/weave_chat_replay> here");
  });

  it("replays nothing without room", () => {
    assert.isNull(replay({ budgetTokens: 0 }));
  });
});

describe("chatReplayPreview", () => {
  it("estimates turns per budget from the thread's own chat", () => {
    const long = "x".repeat(9_000);
    const rows = [
      row(item(1, 1, 1, { type: "user_message", text: "inherited" }), "inherited"),
      ...Array.from({ length: 6 }, (_, index) => [
        row(item(index + 2, 1, index, { type: "user_message", text: `request ${index}` })),
        row(item(index + 2, 2, index, { type: "assistant_message", text: long })),
      ]).flat(),
    ];
    const preview = chatReplayPreview({
      rows,
      hasEarlier: true,
      runs: Array.from({ length: 8 }, (_, index) => run(index + 1)),
      delegated: false,
    });
    assert.strictEqual(preview.unsupported, null);
    assert.strictEqual(preview.eligibleMessages, 12);
    assert.strictEqual(preview.eligibleUserMessages, 6);
    assert.strictEqual(preview.inheritedMessages, 1);
    assert.isTrue(preview.truncated);
    const turns = (priority: "chronological" | "user_first") =>
      preview.estimates
        .filter((estimate) => estimate.priority === priority)
        .map((estimate) => estimate.turns);
    const chronological = turns("chronological");
    assert.deepStrictEqual(
      chronological,
      chronological.toSorted((a, b) => a - b),
    );
    assert.isAbove(chronological.at(-1)!, chronological[0]!);
    // User-first fits every short request even where the long reports run out of room.
    const userFirst = preview.estimates.find(
      (estimate) => estimate.priority === "user_first" && estimate.tokens === 2_000,
    );
    assert.strictEqual(userFirst?.userMessages, 6);
  });

  it("says why a delegated thread never replays", () => {
    const preview = chatReplayPreview({ rows: [], hasEarlier: false, runs: [], delegated: true });
    assert.strictEqual(preview.unsupported, "delegated");
    assert.strictEqual(preview.eligibleMessages, 0);
  });
});
